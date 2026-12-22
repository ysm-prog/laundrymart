/**
 * Turning one of our invoices into the JSON Xero wants. **No I/O in here.**
 *
 * Modelled on `ysm-prog/ysm-hub`'s `lib/_xero-invoice.js`: an `ACCREC` invoice
 * carrying a Contact, LineItems, a DueDate and the invoice number in both
 * `InvoiceNumber` and `Reference`. Kept pure and separate from the fetch for
 * the reason this repo keeps re-learning — `plan.ts` and `order-items.ts` were
 * both unreachable from a test while they lived beside their I/O, and both
 * shipped broken behind a green `verify`. The mapping is the part with rules in
 * it, so the mapping is the part with tests.
 */

import { xeroPushRefusal } from "@/lib/domain/xero-readiness";

/** Xero rejects a line with no description, so there is always a fallback. */
const FALLBACK_DESCRIPTION = "Laundry services";

/**
 * Australian GST. `OUTPUT` is the 10% rate on sales; `EXEMPTOUTPUT` is what a
 * non-taxable line gets. `invoice_lines.taxable` already carries that decision
 * per line — it is set from the agreement line or the price list — so this
 * reads it rather than re-deciding it.
 */
export const TAX_TYPE_TAXABLE = "OUTPUT";
export const TAX_TYPE_EXEMPT = "EXEMPTOUTPUT";

export type PayloadInvoice = {
  invoice_number: string;
  issue_date: string | null;
  due_date: string | null;
  purchase_order_number: string | null;
  notes: string | null;
};

export type PayloadLine = {
  description: string | null;
  quantity: number | string | null;
  unit_price: number | string | null;
  /** What the line bills. Only consulted where quantity × price does not produce it. */
  amount?: number | string | null;
  taxable: boolean | null;
  /**
   * The account **this line was explicitly coded to**, as the code is in Xero.
   *
   * Read through `invoice_lines.gl_account_id → gl_accounts.xero_account_code`.
   * This is somebody's deliberate decision about one line, so it beats
   * everything below it — see `resolveAccountCode`.
   */
  account_code?: string | null;
  /**
   * The account this line's **item** is coded to, as the code is in Xero.
   *
   * Read through `invoice_lines.item_id → items.income_account_id →
   * gl_accounts.xero_account_code`. The standing answer for "where does money
   * for this kind of work land", used when nobody has coded the line itself.
   */
  item_account_code?: string | null;
  /**
   * This line's item code **as it is in Xero** (`items.xero_item_code`).
   *
   * Deliberately not `items.item_code`: that is the code staff type here, and
   * Xero refuses an invoice naming an `ItemCode` its own inventory does not
   * carry. Sending our code on the assumption the two match would turn one
   * mismatched item into every invoice failing to push.
   */
  item_code?: string | null;
};

export type PayloadCustomer = {
  business_name: string;
  trading_name: string | null;
  billing_email: string | null;
  xero_contact_id: string | null;
  xero_contact_name: string | null;
  billing_address_line1: string | null;
  billing_address_line2: string | null;
  billing_suburb: string | null;
  billing_state: string | null;
  billing_postcode: string | null;
};

export type XeroInvoicePayload = Record<string, unknown>;

/** A code that is present but blank is no code at all. */
function clean(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

/**
 * Which account a line is coded to in Xero — the whole ladder, in one place.
 *
 * Three tiers, most specific first:
 *
 *   1. **the line's own account**, when somebody coded this particular line;
 *   2. **its item's income account**, the standing answer for that kind of work;
 *   3. **the laundry's default sales account**, for the many lines that carry
 *      no item at all — a fuel levy, a contract minimum, a consolidated laundry
 *      charge.
 *
 * The first tier is why this function exists. `invoice_lines.gl_account_id` is
 * a person's deliberate decision about one line; resolving the item's account
 * ahead of it would quietly send a different code to Xero from the one they
 * chose, and nobody would find out until a bookkeeper reconciled.
 *
 * Every tier resolves to a **Xero** code, never one of ours: each is read
 * through `gl_accounts.xero_account_code`, which is null until somebody says
 * what the matching Xero code is. `invoice_lines.account_code` — our own code,
 * snapshotted when the line was written — is deliberately *not* a tier here.
 * Sending it would be sending a code from our chart to somebody else's, and
 * Xero refuses an invoice naming a code it does not carry.
 */
export function resolveAccountCode(sources: {
  line?: string | null;
  item?: string | null;
  fallback?: string | null;
}): string | null {
  return clean(sources.line) ?? clean(sources.item) ?? clean(sources.fallback);
}

/** `numeric` comes back from PostgREST as a string; treat both, reject neither. */
function toNumber(value: number | string | null | undefined): number {
  if (value === null || value === undefined) return 0;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/**
 * The Xero Contact for a customer.
 *
 * `ContactID` when we already know it — that is what makes the second invoice
 * for a customer attach to the same contact instead of creating a duplicate.
 * Otherwise a name and an email, and Xero creates or matches on the name.
 */
export function buildContact(customer: PayloadCustomer): Record<string, unknown> {
  if (customer.xero_contact_id) {
    return { ContactID: customer.xero_contact_id };
  }

  const contact: Record<string, unknown> = {
    Name: customer.xero_contact_name ?? customer.business_name,
  };
  if (customer.billing_email) contact.EmailAddress = customer.billing_email;

  // Only send an address if there is one worth sending. Xero accepts a partial
  // address, and an object of nulls is worse than no object.
  const line1 = customer.billing_address_line1;
  if (line1) {
    contact.Addresses = [{
      AddressType: "STREET",
      AddressLine1: line1,
      ...(customer.billing_address_line2 ? { AddressLine2: customer.billing_address_line2 } : {}),
      ...(customer.billing_suburb ? { City: customer.billing_suburb } : {}),
      ...(customer.billing_state ? { Region: customer.billing_state } : {}),
      ...(customer.billing_postcode ? { PostalCode: customer.billing_postcode } : {}),
      Country: "Australia",
    }];
  }
  return contact;
}

/**
 * The whole invoice.
 *
 * `Status: "AUTHORISED"` because we only ever push an invoice this app has
 * already issued — a draft is not pushed at all, so pushing it as a Xero draft
 * would put the two systems in different states on purpose.
 *
 * A line with no unit price is still sent. A zero-priced line is a real thing
 * in this domain (an included allowance, a goodwill replacement) and silently
 * dropping it would make the Xero total disagree with ours.
 */
export function buildInvoicePayload({
  invoice, lines, customer, defaultAccountCode = null,
}: {
  invoice: PayloadInvoice;
  lines: readonly PayloadLine[];
  customer: PayloadCustomer;
  /**
   * The laundry's default sales account, chosen once on the Xero settings
   * screen beside the bank account payments post to.
   *
   * It exists because **most invoice lines carry no item at all** — a fuel
   * levy, a contract minimum, a consolidated laundry charge — so item-level
   * coding alone would leave uncoded precisely the lines a bookkeeper has to
   * sort out by hand. It is the last tier: a line's own account wins, then its
   * item's. See `resolveAccountCode`.
   */
  defaultAccountCode?: string | null;
}): XeroInvoicePayload {
  const lineItems = lines.map((line) => {
    // Trimmed rather than trusted: a code that is present but blank is the same
    // as no code, and sending `AccountCode: ""` is a rejection rather than a
    // no-op.
    const account = resolveAccountCode({
      line: line.account_code,
      item: line.item_account_code,
      fallback: defaultAccountCode,
    });
    const item = clean(line.item_code);
    const description = line.description?.trim() || FALLBACK_DESCRIPTION;
    const quantity = toNumber(line.quantity);
    const unitPrice = toNumber(line.unit_price);
    /*
     * Xero works a line out as quantity × price and would bill $99.99 for an
     * amount set to $100 over 3. Such a line goes as one at the exact amount,
     * with the quantity in the words, so both documents come to the same total.
     */
    const amount = line.amount === undefined || line.amount === null ? null : toNumber(line.amount);
    const inexact = amount !== null && Math.round(quantity * unitPrice * 100) !== Math.round(amount * 100);
    return {
      Description: inexact ? `${description} (quantity ${quantity})` : description,
      Quantity: inexact ? 1 : quantity,
      UnitAmount: inexact ? amount : unitPrice,
      TaxType: line.taxable === false ? TAX_TYPE_EXEMPT : TAX_TYPE_TAXABLE,
      ...(account ? { AccountCode: account } : {}),
      ...(item ? { ItemCode: item } : {}),
    };
  });

  const payload: XeroInvoicePayload = {
    Type: "ACCREC",
    Status: "AUTHORISED",
    // **A line amount here already includes GST, so Xero must be told to
    // extract the tax rather than add it.** This said `"Exclusive"` until
    // 2026-08-26, which was correct while `recalculate_invoice` added GST on top
    // of the lines (0006: `total = subtotal + tax`). `0043_myob_invoice_lines`
    // moved that to inclusive — `total = subtotal`, with the tax taken out of
    // the same figure — and this string did not follow, so Xero was being asked
    // to add 10% on top of a number that already carried it. A $72.70 line was
    // $72.70 on our invoice and $79.97 in the customer's books.
    //
    // The invariant that makes `"Inclusive"` the right answer, rather than just
    // the opposite of the wrong one: our invoice total **is** the sum of its
    // line amounts (`recalculate_invoice` adds nothing to it), and under
    // `"Inclusive"` Xero's total is the sum of its line amounts too. Under
    // `"Exclusive"` it is that sum plus tax, which is a different document.
    // `payloadTotal()` is that invariant as a function, so the two cannot drift
    // apart again without a test failing.
    LineAmountTypes: "Inclusive",
    Contact: buildContact(customer),
    InvoiceNumber: invoice.invoice_number,
    Reference: invoice.purchase_order_number || invoice.invoice_number,
    LineItems: lineItems,
  };

  // Xero wants YYYY-MM-DD and infers today if a date is missing, which is
  // wrong for an invoice issued last week — so send what we have and omit
  // rather than invent.
  if (invoice.issue_date) payload.Date = invoice.issue_date;
  if (invoice.due_date) payload.DueDate = invoice.due_date;

  return payload;
}

/**
 * What Xero will make this invoice come to, on the payload as written.
 *
 * A model of Xero's own arithmetic rather than a restatement of ours, which is
 * the only version worth having: it reads `LineAmountTypes` and therefore
 * **changes answer if the basis changes**. A helper that summed the lines
 * regardless would have agreed with itself just as happily while Xero billed
 * 10% more, which is the defect this exists to stop coming back.
 *
 *   Inclusive → the invoice is the sum of the line amounts; GST is inside them.
 *   Exclusive → it is that sum plus GST on every taxable line.
 *
 * Since `0043_myob_invoice_lines`, `recalculate_invoice` computes
 * `invoices.total` as the plain sum of the line amounts — the tax is taken out
 * of that figure, never added to it — so `Inclusive` is the basis that makes
 * Xero's document and ours the same document.
 *
 * Our stored total to the cent: a line whose amount is not its quantity times its
 * price (summed charges, or an amount set by hand) is sent as one at that amount.
 */
export function payloadTotal(payload: XeroInvoicePayload, gstRate = 0.1): number {
  const lines = (payload.LineItems as Array<Record<string, unknown>> | undefined) ?? [];
  const exclusive = payload.LineAmountTypes === "Exclusive";

  const total = lines.reduce((running, line) => {
    const quantity = typeof line.Quantity === "number" ? line.Quantity : 0;
    const unit = typeof line.UnitAmount === "number" ? line.UnitAmount : 0;
    const amount = quantity * unit;
    // Under Exclusive, Xero adds the tax to every line it treats as taxable.
    const tax = exclusive && line.TaxType === TAX_TYPE_TAXABLE ? amount * gstRate : 0;
    return running + amount + tax;
  }, 0);

  return Math.round(total * 100) / 100;
}

/**
 * Whether an invoice may be pushed at all.
 *
 * Draft and void never go: a draft has not been agreed with anybody, and a void
 * one is a record of something that is not owed. Both are the app's own states,
 * checked here so the two callers (issuing, and the manual retry) cannot
 * disagree about it.
 */
export function canPushToXero(status: string, source?: string | null): boolean {
  // Brief 1.2: an invoice brought in from MYOB is never sent — its history went
  // into Xero separately. `xeroPushRefusal` is the rule and the sentence.
  return xeroPushRefusal({ status, source }) === null;
}

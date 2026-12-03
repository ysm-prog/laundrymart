import Link from "next/link";
import { approveJobConfirmation } from "@/lib/domain/confirmations";
import { createClient } from "@/lib/supabase/server";
import { attachListPrices } from "@/lib/items/list-prices";
import type { CodingAccount, CodingItem } from "@/components/coding-pickers";
import { can, type Role } from "@/lib/roles";
import { money, dateTime } from "@/lib/format";
import {
  BILLING_STATUS_BLURBS, BILLING_STATUS_LABELS, chargesAreEditable, type BillingStatus,
} from "@/lib/domain/billing";
import { CHARGE_TYPE_LABELS, gstPhrase, inclusiveTotals, type ChargeType } from "@/lib/domain/pricing";
import { jobChargeSubtotal } from "@/lib/domain/job-pricing";
import { loadJobCharges, loadRateCard } from "@/lib/orders/job-billing";
import { Badge, ButtonLink, Card, DataTable, EmptyState, Notice } from "@/components/ui";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { SubmitButton } from "@/components/form";
import { JobChargesEditor } from "./job-charges-editor";
import { tenantGstRate } from "@/lib/gst";
import {
  approveJobCharges, markJobNotBillable, priceJobCharges, reopenJobCharges, updateJobCharges,
} from "../billing-actions";

/**
 * What this job costs, and where it is in the billing lifecycle.
 *
 * Rendered only for `billing.read`, and RLS says the same thing independently —
 * `job_charge_snapshots` is readable through `can_read_billing()` only, so a
 * driver or a dispatcher reads no rows from it even holding a valid session.
 *
 * The card changes shape with the state, because the question changes with it:
 * awaiting review is a working surface with editable lines, and everything after
 * approval is a read-only record with the frozen numbers on it.
 */
export async function ChargesCard({
  orderId, orderNumber, billingStatus, operationalStatus, customerId, role, tenantId, approvedAt,
  needsPrice = false,
}: {
  orderId: string;
  /** Named in the approval's confirmation (brief 1.6). */
  orderNumber: string;
  /** The automatic pricing left something unpriced (`billing_hold_reason`, 0055). */
  needsPrice?: boolean;
  billingStatus: BillingStatus;
  operationalStatus: string;
  customerId: string;
  role: Role;
  /** §23: the item and account lists feed a write, so they name their tenant. */
  tenantId: string;
  approvedAt: string | null;
}) {
  const supabase = await createClient();
  const editable = chargesAreEditable(billingStatus) && can(role, "billing.write");

  // Fetched on every view since the total stopped saying "GST included" blindly:
  // the read-only record has to work out how much GST it holds too.
  const onInvoice = billingStatus === "invoice_generated"
    || billingStatus === "invoice_sent" || billingStatus === "paid";
  const [charges, rateCard, items, accounts, gstRate, invoice] = await Promise.all([
    loadJobCharges(supabase, orderId),
    loadRateCard(supabase, customerId),
    // Only when the charges can still be changed. A frozen job is a record, and
    // fetching an item list and a chart of accounts to render one would be a few
    // hundred rows read for nothing on every view of every historical job.
    editable ? loadCodingItems(supabase, tenantId, customerId) : Promise.resolve([]),
    editable ? loadCodingAccounts(supabase, tenantId) : Promise.resolve([]),
    tenantGstRate(supabase, tenantId),
    onInvoice ? loadJobInvoice(supabase, tenantId, orderId) : Promise.resolve(null),
  ]);

  const subtotal = jobChargeSubtotal(charges);
  const totals = inclusiveTotals(charges, gstRate);
  const canApprove = can(role, "invoices.approve");

  return (
    <Card
      title="Charges"
      description={BILLING_STATUS_BLURBS[billingStatus]}
      actions={<Badge tone={TONES[billingStatus]}>{BILLING_STATUS_LABELS[billingStatus]}</Badge>}
    >
      {billingStatus === "pending" ? (
        <Notice tone="info">
          This job is priced once the work is finished. Completing it puts it in the review
          queue — it never generates an invoice on its own.
        </Notice>
      ) : null}

      {/* The way from a job to its invoice (change request 3): approving puts
          the charges on the customer's draft, and the draft is where Issue and
          Send are. Linked rather than duplicated here, so creating and sending
          an invoice stays the one implementation the invoice page carries —
          with its own confirm, its Xero push and its duplicate controls. */}
      {invoice ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-surface-sunken px-4 py-3">
          <p className="text-sm">
            {invoice.status === "draft"
              ? <>On draft invoice <span className="font-medium">{invoice.invoice_number}</span>. Open it to issue and send the invoice.</>
              : <>Billed on invoice <span className="font-medium">{invoice.invoice_number}</span>.</>}
          </p>
          <ButtonLink href={`/invoices/${invoice.id}`} variant={invoice.status === "draft" ? "primary" : "secondary"}>
            {invoice.status === "draft" ? "Open the draft invoice" : "View invoice"}
          </ButtonLink>
        </div>
      ) : null}

      {billingStatus === "not_billable" ? (
        <Notice tone="warning">This job has been taken out of the billing queue.</Notice>
      ) : null}

      {billingStatus === "awaiting_review" && needsPrice ? (
        <Notice tone="warning" title="Needs a price">
          This job was priced automatically when it was finished, and some of its laundry has
          no price. Add the missing charge below, or set the price on your{" "}
          <Link href="/invoices/prices" className="text-primary hover:underline">laundry price list</Link>{" "}
          and press Re-price this job.
        </Notice>
      ) : null}

      {/* The rate card in play, named. "Why was it this much?" should be
          answerable from the screen the number is on. */}
      {rateCard.card ? (
        <p className="mb-4 text-sm text-muted-foreground">
          Priced from{" "}
          <Link href={`/agreements/${rateCard.card.id}`} className="text-primary hover:underline">
            {rateCard.card.agreement_number} v{rateCard.card.version}
          </Link>
          {approvedAt ? ` · approved ${dateTime(approvedAt)}` : null}
        </p>
      ) : (
        <p className="mb-4 text-sm text-muted-foreground">
          {/* The price list is the tier beneath the card (§21), and this line
              used to deny it existed — which was the same mistake the Price
              button made: it refused outright without a card, and every customer
              on this deployment has none. */}
          {/* Brief 3.10: say what *does* price it, not that somebody types it in. */}
          No contract rates — priced from the customer&rsquo;s own prices, their rate card, your{" "}
          <Link href="/invoices/prices" className="text-primary hover:underline">
            usual prices
          </Link>
          , then the item&rsquo;s own selling price.{" "}
          <Link href={`/customers/${customerId}`} className="text-primary hover:underline">
            Choose their rate card
          </Link>
          .
        </p>
      )}

      {editable ? (
        <>
          <JobChargesEditor
            orderId={orderId}
            gstRate={gstRate}
            action={updateJobCharges}
            initial={charges.map((row) => ({
              key: row.id,
              description: row.description,
              charge_type: row.charge_type as ChargeType,
              quantity: Number(row.quantity),
              unit_price: Number(row.unit_price),
              taxable: row.taxable,
              source_agreement_id: row.source_agreement_id,
              source_agreement_line_id: row.source_agreement_line_id,
              source_item_id: row.source_item_id,
              source_laundry_item_type: row.source_laundry_item_type,
              pricing_model: row.pricing_model,
              gl_account_id: row.gl_account_id,
            }))}
            items={items}
            accounts={accounts}
          />

          <div className="mt-5 flex flex-wrap items-center gap-3 border-t pt-4">
            <form action={priceJobCharges}>
              <input type="hidden" name="id" value={orderId} />
              {/* Replaces every line with today's rate card. Said plainly on the
                  button, because a reviewer who has hand-edited a line needs to
                  know this is not an "update the ones I haven't touched". */}
              {/* Named by tier rather than by "rate card", because the button
                  works for a customer who has none — the price list answers. */}
              <SubmitButton variant="secondary" size="md" pendingLabel="Pricing…">
                {charges.length > 0 ? "Re-price this job" : "Price this job"}
              </SubmitButton>
            </form>

            {canApprove ? (
              <form action={approveJobCharges} className="contents">
                <input type="hidden" name="id" value={orderId} />
                {charges.length > 0 ? (
                  // The freeze, so a second press (brief 1.6) — the sentence says
                  // the amount and that the prices stop being editable.
                  <ConfirmSubmit
                    label={`Approve ${money(subtotal)}`}
                    variant="primary"
                    eyebrow="Prices freeze when you approve"
                    consequence={approveJobConfirmation(orderNumber, subtotal)}
                    pendingLabel="Approving…"
                  />
                ) : (
                  <SubmitButton size="md" pendingLabel="Approving…">Approve charges</SubmitButton>
                )}
              </form>
            ) : null}

            <form action={markJobNotBillable} className="ml-auto">
              <input type="hidden" name="id" value={orderId} />
              <ConfirmSubmit
                label="Not billable"
                eyebrow="Are you sure?"
                consequence="This job will not appear in the invoice queue and no invoice will be raised for it. Nothing is deleted — the job, its laundry and its history all stay."
                reasonName="billing_exclusion_reason"
                reasonLabel="Why is this not billable?"
              />
            </form>
          </div>

          {/* Said beside the button, because the button is where it was
              misread. Approving looks like the moment an invoice appears — it is
              not, and a reviewer who believes it is has no reason to go and
              issue the draft. */}
          {canApprove ? (
            <p className="mt-3 text-sm text-muted-foreground">
              Approving freezes these charges and adds them to this customer&rsquo;s draft
              invoice for the period. It does not create an invoice &mdash; you do that by
              issuing the draft on{" "}
              <Link href="/invoices/drafts" className="text-primary hover:underline">
                Open drafts
              </Link>
              .
            </p>
          ) : null}
        </>
      ) : (
        <>
          <DataTable
            bare
            label="Charges"
            rows={charges}
            empty={
              <EmptyState
                title="No charges recorded"
                description={
                  billingStatus === "awaiting_review"
                    ? "Somebody with billing permission needs to price this job."
                    : "Nothing was charged for this job."
                }
              />
            }
            columns={[
              { header: "Description", cell: (row) => row.description },
              {
                header: "Charge",
                cell: (row) => CHARGE_TYPE_LABELS[row.charge_type as ChargeType] ?? row.charge_type,
                hideBelow: "md",
              },
              { header: "Qty", cell: (row) => String(row.quantity), align: "right", hideBelow: "sm" },
              { header: "Rate", cell: (row) => money(row.unit_price), align: "right", hideBelow: "sm" },
              { header: "Amount", cell: (row) => money(row.amount), align: "right" },
            ]}
          />

          {charges.length > 0 ? (
            <div className="mt-4 flex justify-end border-t pt-4 text-sm">
              <span className="text-muted-foreground">
                Total{" "}
                <span className="ml-2 font-semibold text-foreground tabular-nums">{money(subtotal)}</span>
                <span className="ml-1">{gstPhrase(totals.gst, totals.anyTaxable)}</span>
              </span>
            </div>
          ) : null}

          {/* Sending back is the only way out of `approved` short of an
              invoice, and it exists because a reviewer needs one before the
              numbers reach a customer. Once an invoice is generated the way
              back is to void it, which is said in the guard's own message. */}
          {billingStatus === "approved" && canApprove ? (
            <form action={reopenJobCharges} className="mt-5 flex flex-wrap items-center gap-3 border-t pt-4">
              <input type="hidden" name="id" value={orderId} />
              <ConfirmSubmit
                label="Send back for review"
                eyebrow="Are you sure?"
                consequence="The approved lines are cleared so the job can be priced again, and it leaves the ready-to-invoice queue. No invoice has been raised yet, so nothing a customer has seen changes."
                reasonName="note"
                reasonLabel="Why is it going back?"
                reasonRequired={false}
              />
            </form>
          ) : null}

          {billingStatus === "awaiting_review" && !can(role, "billing.write") ? (
            <Notice tone="info">
              You can see these charges but not change them. Pricing and approval sit with finance.
            </Notice>
          ) : null}
        </>
      )}

      {operationalStatus !== "completed" && billingStatus === "awaiting_review" ? (
        <div className="mt-4">
          <Notice tone="warning">
            This job is not marked completed, so its charges cannot be approved yet.
          </Notice>
        </div>
      ) : null}
    </Card>
  );
}

const TONES: Record<BillingStatus, "neutral" | "info" | "success" | "warning" | "danger"> = {
  pending: "neutral",
  awaiting_review: "warning",
  approved: "info",
  invoice_generated: "info",
  invoice_sent: "info",
  paid: "success",
  not_billable: "neutral",
};

/**
 * The item list and the chart of accounts, for coding a charge where it is made.
 *
 * Both name their tenant rather than leaning on RLS (§23): a platform admin's
 * session reads every laundry, and an id chosen here is posted straight back into
 * a write scoped to one. Both return `[]` rather than throwing when the caller
 * cannot read them — the chart is gated on `purchases.read` since 0036, and a
 * role split later must degrade to "no codes offered" rather than to a 500 on a
 * job page.
 */
async function loadCodingItems(
  supabase: Awaited<ReturnType<typeof createClient>>, tenantId: string, customerId: string,
): Promise<CodingItem[]> {
  const { data } = await supabase
    .from("items")
    .select("id, item_code, name, description, laundry_category, sell_price, "
            // The basis is what decides whether this price is already GST-inclusive.
            + "sell_price_basis, tax_code, income_account_id")
    .eq("tenant_id", tenantId)
    .is("deleted_at", null)
    .eq("status", "active")
    // An item the laundry only *buys* is not something a customer is charged
    // for. Inert on the MYOB import — that export carries no sell/buy flag, so
    // every imported row is both (see `myob/inventory.ts`) — but it is the lever
    // an owner has: untick "I sell this" on the drums of detergent and the fan
    // shafts and they stop being offered here, without deleting stock records
    // the plant still needs.
    .eq("is_sell", true)
    .order("item_code", { nullsFirst: false })
    .limit(500)
    .returns<CodingItem[]>();
  // The laundry price list in front of `items.sell_price`. This is the call site
  // where getting it wrong costs the most: approval **freezes** what a charge
  // says, so a stale rate here is one the customer is billed at on a row nobody
  // can edit afterwards.
  return attachListPrices(supabase, tenantId, customerId, data ?? []);
}

/**
 * The live invoice carrying this job, if any. A void invoice's link is deleted
 * when it releases its jobs, so the newest link is the one that bills it.
 */
async function loadJobInvoice(
  supabase: Awaited<ReturnType<typeof createClient>>, tenantId: string, orderId: string,
): Promise<{ id: string; invoice_number: string; status: string } | null> {
  const { data } = await supabase
    .from("invoice_source_jobs")
    .select("invoices(id, invoice_number, status)")
    .eq("tenant_id", tenantId)
    .eq("order_id", orderId)
    .order("created_at", { ascending: false })
    .limit(5)
    .returns<Array<{ invoices: { id: string; invoice_number: string; status: string } | null }>>();
  return (data ?? []).map((row) => row.invoices)
    .find((row): row is { id: string; invoice_number: string; status: string } =>
      Boolean(row) && row!.status !== "void") ?? null;
}

async function loadCodingAccounts(
  supabase: Awaited<ReturnType<typeof createClient>>, tenantId: string,
): Promise<CodingAccount[]> {
  const { data } = await supabase
    .from("gl_accounts")
    .select("id, code, name, account_type, tax_code, is_header")
    .eq("tenant_id", tenantId)
    .is("deleted_at", null)
    .eq("is_header", false)
    .order("code")
    .limit(1000)
    .returns<CodingAccount[]>();
  return data ?? [];
}

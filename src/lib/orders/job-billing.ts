import type { createClient } from "@/lib/supabase/server";
import type { Session } from "@/lib/auth/context";
import { accountLookupsFor, resolveChargeAccount } from "@/lib/invoices/account-coding";
import { recordAudit } from "@/lib/audit";
import { describeDbError } from "@/lib/actions";
import {
  UNPRICED_REASON_TEXT, itemSellPriceList, jobChargeSubtotal, needsPrice, priceJob, pricingSourceLabel,
  type AutoPriceOutcome, type JobChargeLine, type JobPricingResult, type RateLine, type UnpricedReason,
} from "@/lib/domain/job-pricing";
import { GST_RATE_FALLBACK } from "@/lib/domain/items";
import { itemPriceListFor, priceListFor, type LaundryPriceRow } from "@/lib/domain/laundry-billing";
import { loadCustomerRateCard } from "@/lib/items/rate-cards";
import type { OrderItemInput } from "@/lib/domain/laundry-orders";
import { checkBillingTransition, isBillingStatus, type BillingStatus } from "@/lib/domain/billing";
import { logOrderActivity } from "@/lib/orders/activity";
import {
  LOT_LINE_DESCRIPTION, describeLots, lotChargeLine, type StoredLotPrice,
} from "@/lib/domain/lot-booking";

/**
 * Reading a job's money, in one place.
 *
 * Shared by the job page, the review queue and every action that prices or
 * approves — the same reason `lib/orders/complete.ts` exists. When "what does
 * this job cost?" has two implementations, the screen and the action eventually
 * disagree and the customer is the one who finds out.
 *
 * Everything here uses the caller's RLS-bound client. Since migration 0017 the
 * read policies on `job_charge_snapshots` and `service_agreement_lines` go
 * through `can_read_billing()` / `can_read_pricing()`, so an operational role
 * calling any of this gets empty results rather than a leak — the capability
 * check in front of the action is the courtesy, and the policy is the boundary.
 */

type Client = Awaited<ReturnType<typeof createClient>>;

export type JobForBilling = {
  id: string;
  order_number: string;
  customer_id: string;
  status: string;
  billing_status: BillingStatus;
  completed_at: string | null;
  delivery_required: boolean;
};

/** The job, with the two facts every billing guard needs, or null. */
export async function loadJobForBilling(
  supabase: Client, id: string,
): Promise<JobForBilling | null> {
  const { data } = await supabase
    .from("laundry_orders")
    .select("id, order_number, customer_id, status, billing_status, completed_at, delivery_required")
    .eq("id", id)
    .maybeSingle<{
      id: string; order_number: string; customer_id: string; status: string;
      billing_status: string; completed_at: string | null; delivery_required: boolean;
    }>();
  if (!data) return null;
  return {
    ...data,
    // A value the enum does not know is treated as `pending` rather than cast
    // blindly: an unrecognised billing state must not read as "approved".
    billing_status: isBillingStatus(data.billing_status) ? data.billing_status : "pending",
  };
}

export type StoredCharge = {
  id: string;
  sequence: number;
  description: string;
  charge_type: string;
  quantity: number;
  unit_price: number;
  amount: number;
  taxable: boolean;
  source_agreement_id: string | null;
  source_agreement_line_id: string | null;
  source_item_id: string | null;
  source_laundry_item_type: string | null;
  pricing_model: string | null;
  /** The income account this charge codes to (0039). Carried onto the invoice. */
  gl_account_id: string | null;
  frozen_at: string | null;
};

/** The charges already on a job, in order. */
export async function loadJobCharges(supabase: Client, orderId: string): Promise<StoredCharge[]> {
  const { data } = await supabase
    .from("job_charge_snapshots")
    .select("id, sequence, description, charge_type, quantity, unit_price, amount, taxable, " +
            "source_agreement_id, source_agreement_line_id, source_item_id, " +
            "source_laundry_item_type, pricing_model, gl_account_id, frozen_at")
    .eq("order_id", orderId)
    .order("sequence")
    .returns<StoredCharge[]>();
  return data ?? [];
}

/** The same, for many jobs at once — the queue and the generator both need it. */
export async function loadChargesForJobs(
  supabase: Client, orderIds: readonly string[],
): Promise<Map<string, StoredCharge[]>> {
  const byJob = new Map<string, StoredCharge[]>();
  if (orderIds.length === 0) return byJob;

  const { data } = await supabase
    .from("job_charge_snapshots")
    .select("id, order_id, sequence, description, charge_type, quantity, unit_price, amount, " +
            "taxable, source_agreement_id, source_agreement_line_id, source_item_id, " +
            "source_laundry_item_type, pricing_model, gl_account_id, frozen_at")
    .in("order_id", [...orderIds])
    .order("sequence")
    .returns<Array<StoredCharge & { order_id: string }>>();

  for (const row of data ?? []) {
    const bucket = byJob.get(row.order_id) ?? [];
    bucket.push(row);
    byJob.set(row.order_id, bucket);
  }
  return byJob;
}

export type RateCardContext = {
  card: { id: string; fuel_levy_pct: number; agreement_number: string; version: number } | null;
  lines: RateLine[];
};

/**
 * The rate card a customer is priced on right now, and its lines.
 *
 * "Right now" is the point: this is read at review time and copied into the
 * snapshot. Nothing re-reads it afterwards, so tomorrow's rate change cannot
 * reach back into an approved job.
 */
export async function loadRateCard(supabase: Client, customerId: string): Promise<RateCardContext> {
  const { data: customer } = await supabase
    .from("customers")
    .select("rate_card_agreement_id")
    .eq("id", customerId)
    .maybeSingle<{ rate_card_agreement_id: string | null }>();

  const agreementId = customer?.rate_card_agreement_id ?? null;
  if (!agreementId) return { card: null, lines: [] };

  const [{ data: agreement }, { data: lines }] = await Promise.all([
    supabase
      .from("service_agreements")
      .select("id, agreement_number, version, fuel_levy_pct")
      .eq("id", agreementId)
      .maybeSingle<{ id: string; agreement_number: string; version: number; fuel_levy_pct: number }>(),
    supabase
      .from("service_agreement_lines")
      .select("id, agreement_id, item_id, laundry_item_type, charge_type, pricing_model, " +
              "unit_price, percentage, included_quantity, taxable")
      .eq("agreement_id", agreementId)
      .returns<RateLine[]>(),
  ]);

  return {
    card: agreement
      ? {
          id: agreement.id,
          agreement_number: agreement.agreement_number,
          version: agreement.version,
          fuel_levy_pct: Number(agreement.fuel_levy_pct ?? 0),
        }
      : null,
    lines: (lines ?? []).map((line) => ({
      ...line,
      unit_price: Number(line.unit_price ?? 0),
      included_quantity: Number(line.included_quantity ?? 0),
    })),
  };
}

/** The job's laundry, in the shape the pricer reads. */
export async function loadJobItems(supabase: Client, orderId: string): Promise<OrderItemInput[]> {
  const { data } = await supabase
    .from("laundry_order_items")
    .select("item_id, item_type, custom_description, quantity_type, exact_quantity, bag_count, estimated_quantity, notes, ownership")
    .eq("order_id", orderId)
    .order("created_at")
    .returns<OrderItemInput[]>();
  return data ?? [];
}

export type PricedJob = {
  lines: JobChargeLine[];
  unpriced: JobPricingResult["unpriced"];
  card: RateCardContext["card"];
};

/**
 * Price one job from its customer's current rate card.
 *
 * Never throws and never partially prices: laundry the card cannot cover comes
 * back in `unpriced` for a person to deal with, and the caller decides what to
 * do about it. At review time the answer is "show it beside the charges", never
 * "refuse the whole job" — a reviewer with one unrateable bag still needs to see
 * and approve the other five.
 */
export async function priceJobFromRateCard(
  supabase: Client, tenantId: string, job: Pick<JobForBilling, "id" | "customer_id">,
): Promise<PricedJob> {
  // A job booked by the lot (0066) is priced from its own stored lot price —
  // fixed the day it was booked — and from nothing else: it has no items for a
  // rate card or a price list to answer about. Every pricing path comes through
  // here (completion, Price this job, Price Selected), so they cannot differ.
  const lot = await loadLotBooking(supabase, tenantId, job.id);
  if (lot) {
    if (!lot.price) {
      return {
        lines: [],
        unpriced: [{
          itemType: "other", label: LOT_LINE_DESCRIPTION, description: describeLots(lot.lots),
          reason: "no_rate",
        }],
        card: null,
      };
    }
    return { lines: [lotChargeLine(lot.lots, lot.price)], unpriced: [], card: null };
  }
  return priceItemsForCustomer(supabase, tenantId, job.customer_id, await loadJobItems(supabase, job.id));
}

/**
 * A lot booking's count and stored price, or null for an itemised job.
 *
 * The tenant is named on both reads (§23). The price is read on whichever
 * client the caller holds: a pricing role through `can_read_pricing()`, and the
 * completion pricer on the service role. A caller who may read neither gets a
 * booking with no price, which reports as unpriced rather than as $0.
 */
export async function loadLotBooking(
  supabase: Client, tenantId: string, orderId: string,
): Promise<{ lots: number; notes: string | null; price: StoredLotPrice | null } | null> {
  const { data: job } = await supabase
    .from("laundry_orders")
    .select("booking_type, lot_count, lot_notes")
    .eq("tenant_id", tenantId)
    .eq("id", orderId)
    .maybeSingle<{ booking_type: string | null; lot_count: number | string | null; lot_notes: string | null }>();
  if (!job || job.booking_type !== "lot" || !job.lot_count) return null;
  const { data: price } = await supabase
    .from("laundry_order_lot_prices")
    .select("unit_price_ex_gst, gst_rate, total_ex_gst, gst_amount, total_inc_gst")
    .eq("tenant_id", tenantId)
    .eq("order_id", orderId)
    .maybeSingle<StoredLotPrice>();
  return { lots: Number(job.lot_count), notes: job.lot_notes, price: price ?? null };
}

/**
 * The pricer over laundry that need not be saved yet — the job form's running
 * total (brief 3.4) uses exactly this, so what the counter is shown while
 * taking a job in is what the job will be priced at when it is finished.
 */
export async function priceItemsForCustomer(
  supabase: Client, tenantId: string, customerId: string, items: readonly OrderItemInput[],
): Promise<PricedJob> {
  const [rateCard, priceRows, listCard] = await Promise.all([
    loadRateCard(supabase, customerId),
    // The tier beneath the card (0018). Read unconditionally rather than only
    // when the card is missing, because a card that covers towels and says
    // nothing about sheets is the ordinary case — the fallback is per kind of
    // laundry, not per customer.
    //
    // **The tenant is named rather than left to RLS** (§23), and `tenantId` is a
    // required argument so a new call site cannot forget it. `is_member()` is
    // true of every laundry for a platform admin, and the default list is the
    // row with `customer_id is null` — so unfiltered, two laundries' defaults
    // both come back and `priceListFor` takes whichever the plan happened to
    // return first. This read feeds a write (the frozen snapshot), which is
    // exactly the case that rule exists for.
    supabase
      .from("laundry_prices")
      .select("customer_id, item_type, item_id, unit_price, bag_price, taxable")
      .eq("tenant_id", tenantId)
      .returns<LaundryPriceRow[]>(),
    // The named rate card the customer is on (0068) — between their own
    // prices and the usual list, keyed on the item code like both.
    loadCustomerRateCard(supabase, tenantId, customerId),
  ]);

  // The last tier (brief 1.3): the item master's own selling price, for the
  // items actually on this job. Named by tenant like the list above — this read
  // feeds the same write — and with the laundry's own GST rate, because an
  // exclusive selling price is grossed up before it becomes a line. The name
  // rides along so a line says what the item is (brief 3.5).
  const itemIds = [...new Set(items.map((item) => item.item_id).filter((id): id is string => Boolean(id)))];
  const [{ data: sellRows }, { data: tenant }] = itemIds.length === 0
    ? [{ data: [] as SellRow[] }, { data: null }]
    : await Promise.all([
        supabase.from("items")
          .select("id, name, sell_price, sell_price_basis, tax_code")
          .eq("tenant_id", tenantId)
          .in("id", itemIds)
          .returns<SellRow[]>(),
        supabase.from("tenants").select("gst_rate").eq("id", tenantId)
          .maybeSingle<{ gst_rate: number | null }>(),
      ]);

  const { lines, unpriced } = priceJob({
    items,
    rateLines: rateCard.lines,
    rateCard: rateCard.card ? { id: rateCard.card.id, fuel_levy_pct: rateCard.card.fuel_levy_pct } : null,
    priceList: priceListFor(customerId, priceRows.data ?? []),
    // The same list keyed on the item, which is the more specific answer within
    // this tier — a price written against TOW001 is a price for TOW001.
    itemPriceList: itemPriceListFor(customerId, priceRows.data ?? [], listCard.rows),
    itemSellPrices: itemSellPriceList(sellRows ?? [], Number(tenant?.gst_rate ?? GST_RATE_FALLBACK)),
    itemNames: new Map((sellRows ?? []).map((row) => [row.id, row.name])),
  });

  return { lines, unpriced, card: rateCard.card };
}

type SellRow = {
  id: string; name: string; sell_price: number | null; sell_price_basis: string | null; tax_code: string | null;
};

/** Set or clear the `needs_price` mark. Never fails the work it rides on. */
export async function setBillingHold(
  supabase: Client, tenantId: string, orderId: string, hold: "needs_price" | null,
): Promise<void> {
  const { error } = await supabase
    .from("laundry_orders")
    .update({ billing_hold_reason: hold })
    .eq("id", orderId)
    .eq("tenant_id", tenantId);
  if (error) console.error("billing hold update failed", { orderId, error: error.message });
}

/**
 * Price a job the moment it is finished (brief 1.3, gap G3).
 *
 * `LJ00032` sat at "No charges yet" after delivery until somebody pressed
 * **Price this job**, and four of the five jobs then awaiting review were
 * unpriced — the oldest taken in on 27 August. So completion now runs the very
 * pricing the button runs (`priceJobFromRateCard`: rate card, then the
 * customer's laundry price, then the house price, then the item's selling
 * price) and writes the result. **It never approves**: a person still checks
 * and approves, and approval is still the freeze.
 *
 * **On the service-role client, and why.** The person finishing the job is as
 * often a delivery round or a driver as the office, and neither can read a
 * price or write a charge — `can_read_pricing()` and `can_write_billing()`
 * (0017, 0033) see to that, correctly. Pricing the job is the business's
 * bookkeeping, not theirs, so it runs with the service role — and therefore
 * every read and write here names the tenant from the session (§2), and every
 * id is one derived from a tenant-filtered read of the job itself.
 *
 * A job that already carries charges is left alone, so this can never write
 * over a reviewer's work; and nothing here throws — a failure to price leaves
 * the job exactly where completion put it, in review, unpriced.
 */
export async function autoPriceCompletedJob(
  admin: Client, session: Session, orderId: string,
): Promise<AutoPriceOutcome> {
  try {
    const { data: job } = await admin
      .from("laundry_orders")
      .select("id, order_number, customer_id, status, billing_status")
      .eq("id", orderId)
      .eq("tenant_id", session.tenantId)
      .maybeSingle<{ id: string; order_number: string; customer_id: string; status: string; billing_status: string }>();
    if (!job || job.status !== "completed" || job.billing_status !== "awaiting_review") {
      return { state: "skipped" };
    }

    const { count } = await admin
      .from("job_charge_snapshots")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", session.tenantId)
      .eq("order_id", job.id);
    if ((count ?? 0) > 0) return { state: "skipped" };

    const priced = await priceJobFromRateCard(admin, session.tenantId, job);
    if (priced.lines.length > 0) {
      const saved = await saveJobCharges(admin, session.tenantId, job.id, priced.lines);
      if (!saved.ok) {
        console.error("automatic pricing could not save", { orderId, error: saved.error });
        await setBillingHold(admin, session.tenantId, job.id, "needs_price");
        return {
          state: "needs_price", orderNumber: job.order_number,
          lines: 0, unpriced: priced.unpriced.length, note: "",
        };
      }
    }

    const hold = needsPrice(priced);
    await setBillingHold(admin, session.tenantId, job.id, hold ? "needs_price" : null);

    const subtotal = jobChargeSubtotal(priced.lines);
    const source = pricingSourceLabel(priced.lines, priced.card);
    await logOrderActivity(admin, session, job.id, {
      activity_type: "updated",
      next: {
        billing: hold ? "needs_price" : "priced", priced_from: source,
        lines: priced.lines.length, unpriced: priced.unpriced.length, subtotal, automatic: true,
      },
      note: hold
        ? "Priced automatically when the job was finished. Some of it still needs a price."
        : "Priced automatically when the job was finished.",
    });

    return hold
      ? {
          state: "needs_price", orderNumber: job.order_number, lines: priced.lines.length,
          unpriced: priced.unpriced.length, note: describeUnpriced(priced.unpriced),
        }
      : { state: "priced", orderNumber: job.order_number, lines: priced.lines.length, subtotal, source };
  } catch (cause) {
    console.error("automatic pricing threw", { orderId, cause });
    return { state: "skipped" };
  }
}

/**
 * Price one job and write the result — the whole of the Price button.
 *
 * Lives here rather than in either `"use server"` file for the reason
 * `approveJob` does: a `"use server"` module can export nothing but server
 * actions, so a helper there becomes a POST endpoint of its own. Shared by the
 * single Price button on the job page and Price Selected on the queue, so a
 * selection of twenty cannot take a different path from a selection of one.
 *
 * **What it will and will not refuse.** It refuses a job that is not awaiting
 * review, a job with no laundry on it, and a job where *nothing at all* could be
 * priced. It does **not** refuse a customer who holds no rate card: the laundry
 * price list (0018) is a real pricing tier and not a consolation prize — on the
 * live deployment no customer holds a card, so refusing on that basis made the
 * button useless for every job and left hand-entry as the only path, while the
 * list-priced lines were computed and thrown away a few statements later.
 *
 * Laundry that neither tier covers still comes back in `unpriced`, because that
 * is a gap somebody must decide about rather than a zero line.
 */
export async function priceAndSaveJob(
  supabase: Client, session: Session, orderId: string,
): Promise<
  | {
      ok: true; orderNumber: string; customerId: string;
      lines: number; unpriced: number; subtotal: number; source: string;
      /**
       * What to say about the rows that were not priced, already in the words a
       * reviewer can act on. A bare count sent them looking; naming the laundry
       * and the reason names the screen that fixes it.
       */
      unpricedNote: string;
    }
  | { ok: false; orderNumber: string | null; customerId: string | null; card: RateCardContext["card"]; error: string }
> {
  const job = await loadJobForBilling(supabase, orderId);
  if (!job) {
    return { ok: false, orderNumber: null, customerId: null, card: null, error: "That job could not be found." };
  }

  const refuse = (error: string, card: RateCardContext["card"] = null) =>
    ({ ok: false as const, orderNumber: job.order_number, customerId: job.customer_id, card, error });

  if (job.billing_status !== "awaiting_review") {
    return refuse(`${job.order_number}: charges can only be changed while a job is awaiting review.`);
  }

  const { lines, unpriced, card } = await priceJobFromRateCard(supabase, session.tenantId, job);

  if (lines.length === 0 && unpriced.length === 0) {
    return refuse(`${job.order_number}: there is no laundry on this job, so there is nothing to price.`, card);
  }
  if (lines.length === 0) {
    await setBillingHold(supabase, session.tenantId, job.id, "needs_price");
    return refuse(
      `${job.order_number}: nothing on this job could be priced — `
      + (card
        ? "neither their contract rates nor any price list has a rate for what is on it."
        : "no price list — theirs, their rate card's or your usual one — has a rate for what is on it."),
      card,
    );
  }

  const saved = await saveJobCharges(supabase, session.tenantId, job.id, lines);
  if (!saved.ok) return refuse(`${job.order_number}: ${saved.error}`, card);
  // On the Needs a price list exactly while something on it is still unpriced.
  await setBillingHold(supabase, session.tenantId, job.id, unpriced.length > 0 ? "needs_price" : null);

  const source = pricingSourceLabel(lines, card);
  const subtotal = jobChargeSubtotal(lines);

  await logOrderActivity(supabase, session, job.id, {
    activity_type: "updated",
    next: { billing: "priced", priced_from: source, lines: lines.length, subtotal },
  });
  await recordAudit(session, {
    entity: "laundry_order", entityId: job.id, action: "update",
    summary: `${job.order_number}: priced from ${source}`,
    metadata: { lines: lines.length, unpriced: unpriced.length },
  });

  return {
    ok: true,
    orderNumber: job.order_number,
    customerId: job.customer_id,
    lines: lines.length,
    unpriced: unpriced.length,
    unpricedNote: describeUnpriced(unpriced),
    subtotal,
    source,
  };
}

/**
 * The gap, said so somebody can close it.
 *
 * "N item(s) had no rate on the card or the price list" was the whole of it, and
 * it was wrong as well as vague once bag-measured lots stopped being billed at
 * the piece rate: the commonest gap on this deployment is a lot counted in bags
 * with no price per bag, which that sentence sends the owner to fix in the wrong
 * column. Grouped by reason and capped at three examples, because a job with
 * eleven unpriced rows has one or two causes.
 */
function describeUnpriced(unpriced: JobPricingResult["unpriced"]): string {
  if (unpriced.length === 0) return "";

  const byReason = new Map<UnpricedReason, string[]>();
  for (const entry of unpriced) {
    const bucket = byReason.get(entry.reason) ?? [];
    bucket.push(entry.label);
    byReason.set(entry.reason, bucket);
  }

  const parts = [...byReason].map(([reason, labels]) => {
    const shown = [...new Set(labels)];
    const named = shown.slice(0, 3).join(", ")
      + (shown.length > 3 ? ` and ${shown.length - 3} more` : "");
    return `${named} — ${UNPRICED_REASON_TEXT[reason]}`;
  });

  return ` Not priced: ${parts.join("; ")}.`;
}

/**
 * Write a job's charge lines, replacing whatever was there.
 *
 * One RPC, one transaction — the same reason `save_laundry_order_items` exists.
 * A delete-then-insert over PostgREST has a window in which the job costs
 * nothing, and nothing to roll back if the second call fails.
 *
 * The function refuses outright unless the job is `awaiting_review`, so this
 * cannot re-price an approved job even if a caller forgets to check.
 *
 * **This is also where a charge gets its GL code, and it is the only such
 * place.** Both writers come through here — the automatic pricer and the review
 * screen's own save — so resolving the whole ladder once here means a priced
 * line and a hand-picked one are coded identically, and neither caller can
 * forget. A line that already names an account keeps it: choosing a code on the
 * Charges screen is a deliberate override of whatever the item says. Below that
 * the item's income account answers, and below *that* the charge type's default
 * (0044) — which is what codes a fuel levy, the line that names no item at all
 * and so reached the books uncoded however carefully the items were set up.
 */
export async function saveJobCharges(
  supabase: Client, tenantId: string, orderId: string, lines: readonly JobChargeLine[],
): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  // §23: a read that feeds a write names its tenant. A platform admin's session
  // reads every laundry, and an item resolved across the boundary would code one
  // business's charge to another's chart.
  const lookups = await accountLookupsFor(supabase, tenantId, lines);

  const coded = lines.map((line) => ({
    ...line,
    gl_account_id: resolveChargeAccount(line, lookups),
  }));

  const { data, error } = await supabase.rpc("save_job_charge_snapshot", {
    p_order_id: orderId,
    p_lines: coded,
  });
  if (error) {
    return { ok: false, error: error.message.replace(/^ERROR:\s*/, "") };
  }
  return { ok: true, count: Number(data ?? 0) };
}

/**
 * Approve one job's charges — the freeze itself.
 *
 * Lives here, in a plain module, rather than in either `"use server"` file that
 * calls it: a `"use server"` module can export nothing but server actions, so an
 * exported helper there becomes a POST endpoint of its own. It is shared by the
 * single approval on the job page and the bulk approval on the queue, so a
 * selection of twenty cannot take a different path from a selection of one.
 */
export async function approveJob(
  supabase: Client, session: Session, orderId: string,
): Promise<{ ok: true; orderNumber: string; subtotal: number } | { ok: false; error: string }> {
  const job = await loadJobForBilling(supabase, orderId);
  if (!job) return { ok: false, error: "That job could not be found." };

  const charges = await loadJobCharges(supabase, orderId);
  const allowed = checkBillingTransition(job.billing_status, "approved", {
    operationalStatus: job.status,
    chargeCount: charges.length,
  });
  if (!allowed.ok) return { ok: false, error: `${job.order_number}: ${allowed.reason}` };

  // Freeze first. If the status write then fails, the job is still awaiting
  // review with frozen lines — which reads as "approved but not recorded" and
  // is recoverable. The other order would leave an approved job whose charges
  // were still editable, which is the one state this feature exists to prevent.
  const { error: freezeError } = await supabase.rpc("freeze_job_charges", { p_order_id: orderId });
  if (freezeError) return { ok: false, error: describeDbError(freezeError) };

  const { error } = await supabase
    .from("laundry_orders")
    .update({
      billing_status: "approved",
      billing_approved_at: new Date().toISOString(),
      billing_approved_by: session.userId,
      // Approved means a person has decided the price; it no longer needs one.
      billing_hold_reason: null,
    })
    .eq("id", orderId)
    .eq("tenant_id", session.tenantId)
    // Re-stated as a filter as well as checked above: two reviewers pressing
    // Approve at the same moment must not both write, or the second would move
    // a job that had already left review.
    .eq("billing_status", "awaiting_review");
  if (error) return { ok: false, error: describeDbError(error) };

  const subtotal = jobChargeSubtotal(charges);
  await logOrderActivity(supabase, session, orderId, {
    activity_type: "status_changed",
    previous: { billing_status: job.billing_status },
    next: { billing_status: "approved", subtotal },
  });
  await recordAudit(session, {
    entity: "laundry_order", entityId: orderId, action: "status_change",
    summary: `${job.order_number}: charges approved`,
    metadata: { subtotal, lines: charges.length },
  });

  return { ok: true, orderNumber: job.order_number, subtotal };
}

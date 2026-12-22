"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { assertCapability } from "@/lib/auth/context";
import { createClient } from "@/lib/supabase/server";
import { can } from "@/lib/roles";
import { recordAudit } from "@/lib/audit";
import {
  checkbox, describeDbError, done, fail, firstIssue,
  optionalDate, optionalText, optionalUuid, returnTo, toObject,
} from "@/lib/actions";
import { parseOrderItems } from "./order-items";
import { bookingColumns, readBookingForm, type BookingAnswer } from "@/lib/domain/lot-booking";
import {
  answersFromForm, carryAnswers, takeAnotherHref, TAKE_ANOTHER_FIELD, TAKE_ANOTHER_VALUE, withoutParam,
} from "./carry";
import {
  DELIVERY_WINDOWS, ORDER_PRIORITIES, ORDER_STATUS_LABELS, RECEIVED_VIA,
  STAGE_CONTROLS, capabilitiesForMove, checkTransition, isOrderStatus,
  leavesTheRound, receivedDateMove, receivedInstant, receivedInFuture, RECEIVED_IN_FUTURE_MESSAGE,
  validateItem,
  type OrderItemInput, type OrderStatus,
} from "@/lib/domain/laundry-orders";
import { isClockTime, toInstant, toZonedDate } from "@/lib/domain/timezone";
import {
  billingPeriodFor, describePeriod, samePeriod, type BillingPeriod,
} from "@/lib/domain/billing-period";
import { removeJobFromDraft } from "@/lib/invoices/open-draft";
import { placeApprovedJobs } from "@/lib/orders/approve";
import { logOrderActivity } from "@/lib/orders/activity";
import { autoAssignOnReady, autoAssignSentence } from "@/lib/runs/auto-assign";
import { completeLaundryOrder } from "@/lib/orders/complete";
import { autoPriceSentence } from "@/lib/domain/job-pricing";
import { autoApproveSentence } from "@/lib/orders/auto-approve";
import { retireStopIfEmpty } from "@/lib/runs/assign";
import { laundryWorkflow } from "@/lib/orders/workflow";

/**
 * Writes for the laundry-jobs module.
 *
 * Same shape as every other action file here: derive the tenant from the
 * session, validate with Zod, `return fail(...)` / `return done(...)` so the
 * message rides the flash cookie and TypeScript can narrow after the call.
 *
 * Two rules are specific to this module and worth stating once:
 *
 * - **Nothing is deleted.** A job that should not have been taken is cancelled,
 *   with a reason and a timestamp, and keeps its items and its whole timeline.
 * - **Every material change writes an activity row** in the same call that made
 *   it, so the timeline on the job page is a record of what happened rather than
 *   a reconstruction from column values.
 */

const LIST = "/orders";

/* ------------------------------------------------------------- validation */

/** A clock time from `<input type="time">`, absent when the field was left blank. */
const optionalTime = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
  z.string().refine(isClockTime, "Use the time picker").optional(),
);

const requiredTime = z.string().refine(isClockTime, "Use the time picker");

const orderSchema = z.object({
  customer_id: z.string().uuid("Please select a customer."),
  received_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Please select a valid date."),
  // No `received_time`: the form does not ask for it, so requiring one here
  // would refuse every post from it. The time of day is stamped server-side —
  // see `receivedInstant`. The enum stays the full column set rather than the
  // two the form offers, so a job holding a legacy value can still be edited.
  received_via: z.enum(RECEIVED_VIA),
  pickup_date: optionalDate,
  // No `pickup_time`. The form no longer asks for it and nothing reads it, so
  // accepting one here would be a field the schema still required a caller to
  // understand. The column stays, nullable, holding what history put in it.
  pickup_driver_id: optionalUuid,
  delivery_required: checkbox,
  expected_delivery_date: optionalDate,
  expected_collection_date: optionalDate,
  delivery_window: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.enum(DELIVERY_WINDOWS).optional(),
  ),
  expected_delivery_time: optionalTime,
  use_custom_address: checkbox,
  delivery_address: optionalText,
  delivery_instructions: optionalText,
  special_instructions: optionalText,
  priority: z.enum(ORDER_PRIORITIES),
  assigned_to: optionalUuid,
  /**
   * The collection this job is being taken in from (0050), when the form was
   * seeded from one. **Deliberately absent from `toRow`**, so it is written by
   * `createOrder` and by nothing else: where a job came from is a fact about the
   * moment it was taken in, and an edit that could move or clear it would let
   * one collection be taken in twice by pointing the first job elsewhere.
   */
  source_pickup_id: optionalUuid,
});

type OrderInput = z.infer<typeof orderSchema>;

/**
 * Does this laundry keep an item master?
 *
 * The gate on requiring an item code, and it is a question about the *data*
 * rather than a setting: a deployment with no sellable items would otherwise
 * have a job form nobody could submit, and a code that cannot be chosen is not a
 * code somebody forgot. The same condition `priceJob` applies before it blames a
 * missing code.
 *
 * A head count, so no rows cross the wire. It fails **open** — a read that
 * errors returns false and the form behaves as it did before, because refusing
 * to take laundry in is a worse outcome than an unpriced row.
 */
async function hasItemMaster(
  supabase: Awaited<ReturnType<typeof createClient>>, tenantId: string,
): Promise<boolean> {
  const { count, error } = await supabase
    .from("items")
    .select("id", { count: "exact", head: true })
    // Named rather than left to RLS (§23): a platform admin reads every laundry,
    // and this answer gates a write scoped to one.
    .eq("tenant_id", tenantId)
    .is("deleted_at", null)
    .eq("status", "active")
    .eq("is_sell", true);
  if (error) return false;
  return (count ?? 0) > 0;
}

/**
 * The rules a single field cannot state on its own, each phrased as the sentence
 * the person at the counter should read. Returns the first problem, or null.
 *
 * `itemCodeRequired` is passed rather than assumed, because it depends on
 * whether this laundry has an item master at all — see `validateItem` and
 * `hasItemMaster` below.
 */
function crossFieldProblem(
  input: OrderInput, items: OrderItemInput[], itemCodeRequired: boolean,
  booking: Extract<BookingAnswer, { ok: true }> = { ok: true, type: "standard" },
): string | null {
  // A lot booking (0066) carries no laundry rows, so none of the item rules
  // apply — not the item code, not the count, not Rental or Own. Its own rule,
  // more than zero lots to at most two decimal places, was settled by `readBookingForm`.
  if (booking.type === "standard") {
    if (items.length === 0) return "Please add at least one laundry item.";
    for (const [index, item] of items.entries()) {
      const problem = validateItem(item, index + 1, { itemCodeRequired });
      if (problem) return problem;
    }
  }

  if (input.delivery_required) {
    if (!input.expected_delivery_date) return "Please select an expected delivery date.";
    if (input.expected_delivery_date < input.received_date) {
      return "The expected delivery date cannot be before the laundry arrived.";
    }
    if (input.delivery_window === "specific_time" && !input.expected_delivery_time) {
      return "Please choose the delivery time, or pick a wider window.";
    }
    if (input.use_custom_address && !input.delivery_address) {
      return "Please enter a delivery address for this job.";
    }
  } else if (input.expected_collection_date && input.expected_collection_date < input.received_date) {
    return "The expected collection date cannot be before the laundry arrived.";
  }

  if (input.received_via === "driver_pickup"
      && input.pickup_date && input.pickup_date > input.received_date) {
    return "The driver cannot have collected the laundry after it was received.";
  }
  return null;
}

/**
 * Only the fields the database column set actually holds, ready to write.
 *
 * `receivedAt` is passed in rather than composed here: creating stamps the
 * current time, editing keeps the time already on the job, and only the caller
 * knows which of the two it is.
 */
function toRow(input: OrderInput, deliveryAddress: string | null, receivedAt: string) {
  const delivery = input.delivery_required;
  return {
    customer_id: input.customer_id,
    received_at: receivedAt,
    received_via: input.received_via,
    // Pickup details only mean anything on a driver collection; carrying them
    // over from a changed answer would leave a drop-off claiming a driver.
    pickup_date: input.received_via === "driver_pickup" ? input.pickup_date ?? null : null,
    // `pickup_time` is deliberately absent from every write. It is out of the
    // workflow, and a legacy value left on a historical row is invisible rather
    // than wrong — which is a better trade than a destructive migration.
    pickup_driver_id: input.received_via === "driver_pickup" ? input.pickup_driver_id ?? null : null,
    delivery_required: delivery,
    expected_delivery_date: delivery ? input.expected_delivery_date ?? null : null,
    expected_collection_date: delivery ? null : input.expected_collection_date ?? null,
    delivery_window: delivery ? input.delivery_window ?? null : null,
    expected_delivery_time:
      delivery && input.delivery_window === "specific_time"
        ? input.expected_delivery_time ?? null
        : null,
    delivery_address_source: delivery && input.use_custom_address ? "custom" : "customer",
    delivery_address: delivery ? deliveryAddress : null,
    delivery_instructions: delivery ? input.delivery_instructions ?? null : null,
    special_instructions: input.special_instructions ?? null,
    priority: input.priority,
    assigned_to: input.assigned_to ?? null,
  };
}

/**
 * The address this job was taken to, frozen at write time.
 *
 * A one-off address is taken as typed. Otherwise the customer's current delivery
 * address is *copied* — read once here and stored — so that a customer who moves
 * next year does not rewrite where last year's linen actually went. That copy is
 * the only customer data this module duplicates, and it is duplicated on purpose.
 */
async function resolveDeliveryAddress(
  supabase: Awaited<ReturnType<typeof createClient>>,
  tenantId: string,
  input: OrderInput,
): Promise<string | null> {
  if (!input.delivery_required) return null;
  if (input.use_custom_address) return input.delivery_address ?? null;

  const { data: location } = await supabase
    .from("customer_locations")
    .select("address_line1, suburb, state, postcode, is_primary")
    .eq("tenant_id", tenantId)
    .eq("customer_id", input.customer_id)
    .eq("is_delivery", true)
    .is("deleted_at", null)
    .order("is_primary", { ascending: false })
    .limit(1)
    .maybeSingle<{
      address_line1: string | null; suburb: string | null;
      state: string | null; postcode: string | null;
    }>();

  const fromSite = [location?.address_line1, location?.suburb, location?.state, location?.postcode]
    .filter(Boolean).join(", ");
  if (fromSite) return fromSite;

  // No delivery site on file — fall back to the billing address rather than
  // storing nothing, so the run sheet still has somewhere to go.
  const { data: customer } = await supabase
    .from("customers")
    .select("billing_address_line1, billing_suburb, billing_state, billing_postcode")
    .eq("tenant_id", tenantId)
    .eq("id", input.customer_id)
    .maybeSingle<{
      billing_address_line1: string | null; billing_suburb: string | null;
      billing_state: string | null; billing_postcode: string | null;
    }>();

  const billing = [
    customer?.billing_address_line1, customer?.billing_suburb,
    customer?.billing_state, customer?.billing_postcode,
  ].filter(Boolean).join(", ");
  return billing || null;
}

/**
 * Where a rejected post goes back to, carrying the answers already given.
 *
 * A failure redirects — that is the flash-cookie convention — so the form is
 * re-rendered by the server and anything held only in the browser is gone. The
 * customer, the received date and the return date the counter picked ride the
 * URL back (`carryAnswers`, shared with the quick-create's return address),
 * and the form adopts each one it is handed.
 */
function backWithCustomer(path: string, formData: FormData): string {
  return carryAnswers(path, answersFromForm(formData));
}

/** The job as it is now, with the two facts every guard here needs. */
async function loadOrder(
  supabase: Awaited<ReturnType<typeof createClient>>,
  id: string,
): Promise<
  {
    id: string; order_number: string; status: OrderStatus; delivery_required: boolean;
    received_at: string;
    /** The round's call this job is riding on, so a move back into the plant can tidy it up. */
    stop_id: string | null;
  } | null
> {
  const { data } = await supabase
    .from("laundry_orders")
    .select("id, order_number, status, delivery_required, received_at, stop_id")
    .eq("id", id)
    .maybeSingle<{
      id: string; order_number: string; status: string;
      delivery_required: boolean; received_at: string; stop_id: string | null;
    }>();
  if (!data || !isOrderStatus(data.status)) return null;
  return { ...data, status: data.status };
}

/* ----------------------------------------------------------------- create */

export async function createOrder(formData: FormData): Promise<void> {
  const session = await assertCapability("orders.write");
  const backTo = returnTo(formData, "/orders/new");
  // Every rejection below comes back with the customer still chosen; the one
  // exception is the customer itself being unusable, which is handled there.
  const backToForm = backWithCustomer(backTo, formData);

  const parsed = orderSchema.safeParse(toObject(formData));
  if (!parsed.success) return fail(backToForm, firstIssue(parsed.error));

  const booking = readBookingForm(toObject(formData));
  if (!booking.ok) return fail(backToForm, booking.error);

  const parsedItems = parseOrderItems(formData.get("items"));
  if (!parsedItems.ok) return fail(backToForm, parsedItems.problem);
  // A lot booking posts no rows; one that somehow did is still saved without
  // them, so a job is never both.
  const items = booking.type === "lot" ? [] : parsedItems.items;

  const supabase = await createClient();
  const problem = crossFieldProblem(
    parsed.data, items,
    booking.type === "standard" && await hasItemMaster(supabase, session.tenantId),
    booking,
  );
  if (problem) return fail(backToForm, problem);

  // Any earlier day is allowed, for anybody who may take laundry in
  // (2026-11-23): a laundry enters jobs after the fact, several days at a time,
  // and refusing a past date refused exactly that work. A later day never is,
  // for anybody (brief 1.5). 0055's trigger is the boundary; this is the
  // sentence in front of it.
  const receivedAt = receivedInstant(parsed.data.received_date);
  if (receivedInFuture(receivedAt)) {
    return fail(backToForm, RECEIVED_IN_FUTURE_MESSAGE);
  }

  const { data: customer, error: customerError } = await supabase
    .from("customers")
    .select("id, business_name, depot_id")
    // **This laundry's customer.** RLS says so for ten of the eleven roles and
    // does not for a platform admin (0019), so without this a job could be
    // raised in one business against a customer of another — which is how
    // LJ00001 came to exist and could then never be given a driver.
    .eq("tenant_id", session.tenantId)
    .eq("id", parsed.data.customer_id)
    .is("deleted_at", null)
    .maybeSingle<{ id: string; business_name: string; depot_id: string | null }>();
  if (customerError) return fail(backToForm, describeDbError(customerError));
  if (!customer) {
    // Deliberately *without* the customer: carrying an id the database will not
    // stand behind would re-open the form still claiming that selection. The
    // dates still ride back, or a backdated job would reopen reading today.
    // `?pickup=` is dropped too: it would re-seed this same customer.
    return fail(carryAnswers(withoutParam(backTo, "pickup"), { ...answersFromForm(formData), customer: null }),
      "That customer could not be found — please select one from the list.");
  }

  const deliveryAddress = await resolveDeliveryAddress(supabase, session.tenantId, parsed.data);

  // Sequential and allocated in Postgres, so two people taking laundry in at the
  // same moment cannot be handed the same number.
  const { data: orderNumber, error: numberError } = await supabase
    .rpc("next_number", { t: session.tenantId, k: "laundry_order", p: "LJ" });
  if (numberError) return fail(backToForm, describeDbError(numberError));

  const { data: order, error } = await supabase
    .from("laundry_orders")
    .insert({
      ...toRow(parsed.data, deliveryAddress, receivedAt),
      // The lot price is not written here, or anywhere in the app: 0066's
      // trigger fixes it on the booking at today's standard price.
      ...bookingColumns(booking),
      tenant_id: session.tenantId,
      depot_id: session.depotId ?? customer.depot_id,
      created_by: session.userId,
      // Drawn above and, until now, thrown away: the column is `not null` with
      // no default, so every single insert died on the constraint instead.
      order_number: orderNumber as string,
      status: "new",
      // Written here and only here. The guard refuses another laundry's
      // collection, one from a different customer, and one already on a live
      // job — the last by name, because 23505 on the unique index behind it
      // reaches the toast as "that value is already in use", which is true and
      // useless to somebody holding a docket.
      source_pickup_id: parsed.data.source_pickup_id ?? null,
    })
    .select("id, order_number")
    .single();
  if (error) return fail(backToForm, describeDbError(error));

  // One transaction inside Postgres — see save_laundry_order_items in 0014.
  // A lot booking has no rows to save.
  const { error: itemsError } = booking.type === "lot"
    ? { error: null }
    : await supabase.rpc("save_laundry_order_items", { p_order_id: order.id, p_items: items });
  if (itemsError) {
    // The job is one statement old and nothing can reference it yet, so the
    // honest outcome is that it never existed rather than an empty job sitting
    // in the list. If even the cleanup fails, say so plainly and link to it.
    const { error: cleanupError } = await supabase
      .from("laundry_orders").delete().eq("id", order.id).eq("tenant_id", session.tenantId);
    if (cleanupError) {
      return fail(`/orders/${order.id}`,
        `Job ${order.order_number} was created but its laundry list could not be saved: ${describeDbError(itemsError)}`);
    }
    return fail(backToForm, describeDbError(itemsError));
  }

  await logOrderActivity(supabase, session, order.id, {
    activity_type: "created",
    next: {
      status: "new",
      items: items.length,
      ...(booking.type === "lot" ? { booking_type: "lot", lots: booking.lots } : {}),
      delivery_required: parsed.data.delivery_required,
      priority: parsed.data.priority,
      // On the timeline because "where did these counts come from?" is the first
      // question about a job nobody remembers typing.
      ...(parsed.data.source_pickup_id ? { from_collection: true } : {}),
    },
  });
  await recordAudit(session, {
    entity: "laundry_order", entityId: order.id, action: "create",
    summary: `${order.order_number} ${customer.business_name}`,
  });

  revalidatePath(LIST);

  // **The simplified workflow** (change request 3, Settings › How you work):
  // the laundry is not running deliveries through the app yet, so a new job is
  // finished the moment it is saved and goes straight to the billing queue —
  // no round, no delivery stage, no completion form. Through the one completion
  // routine, so it is priced (and, where the customer's rates price it cleanly,
  // approved onto their draft) exactly as a job finished any other way. It
  // never issues or sends an invoice: issuing the draft stays a person's act.
  //
  // Completed *as at the day it was received*, so a job typed in after the fact
  // bills to the month its work belongs to rather than the month it was keyed.
  // No handover is recorded — see `recordHandover`. A role that may take laundry
  // in but not move it on is left at New rather than refused; every role that
  // holds `orders.write` today also holds `orders.status`.
  // "Create and take another" (2026-12-03): back to an empty form for the same
  // customer, received the same day the same way, instead of to the job just
  // made. The job is saved either way; only where the counter lands differs.
  const another = formData.get(TAKE_ANOTHER_FIELD) === TAKE_ANOTHER_VALUE;
  const landing = another
    ? takeAnotherHref(answersFromForm(formData), order.id)
    : `/orders/${order.id}`;
  const nextNote = another ? " Enter the next job for the same customer." : "";

  if (can(session.role, "orders.status")
      && await laundryWorkflow(supabase, session.tenantId) === "simplified") {
    const finished = await completeLaundryOrder(supabase, session, {
      id: order.id, order_number: order.order_number, status: "new",
      delivery_required: parsed.data.delivery_required,
    }, {
      at: receivedAt, handledBy: session.userId,
      simplified: true, recordHandover: false,
    });
    if (!finished.ok) {
      // The job exists and its laundry is saved, so this is not a failed
      // creation — it is a job left at New, which the person needs to know.
      return fail(`/orders/${order.id}`,
        `Job ${order.order_number} was created but could not be marked completed: ${finished.error}`);
    }
    revalidatePath("/invoices/awaiting");
    revalidatePath("/invoices/drafts");
    const priced = !can(session.role, "billing.read") || !finished.pricing
      ? ""
      : finished.approval?.state === "approved"
        ? autoApproveSentence(finished.approval)
        : autoPriceSentence(finished.pricing);
    // A take-in still says it came from the collection: that link is what stops
    // the same collection being taken in twice, and nothing else on screen says it.
    const from = parsed.data.source_pickup_id ? " from the collection" : "";
    return done(landing,
      `Job ${order.order_number} created${from} and completed — it is ready to invoice.${priced}${nextNote}`,
      { href: `/orders/${order.id}/docket`, label: "Print the docket" });
  }

  return done(landing, (parsed.data.source_pickup_id
    // Says the link landed, which is the one thing the counter cannot see on the
    // job they are about to be shown and the thing that stops it being taken in
    // a second time.
    ? `Job ${order.order_number} created from the collection.`
    : `Job ${order.order_number} created.`) + nextNote,
    // The docket goes in the bag (brief 3.4): its barcode is what the Laundry
    // board scans to mark the job ready.
    { href: `/orders/${order.id}/docket`, label: "Print the docket" });
}

/* ----------------------------------------------------------------- update */

export async function updateOrder(formData: FormData): Promise<void> {
  const session = await assertCapability("orders.write");
  const id = z.string().uuid().safeParse(formData.get("id"));
  if (!id.success) return fail(LIST, "That job could not be found.");
  const backTo = backWithCustomer(`/orders/${id.data}/edit`, formData);

  const parsed = orderSchema.safeParse(toObject(formData));
  if (!parsed.success) return fail(backTo, firstIssue(parsed.error));

  const booking = readBookingForm(toObject(formData));
  if (!booking.ok) return fail(backTo, booking.error);

  const parsedItems = parseOrderItems(formData.get("items"));
  if (!parsedItems.ok) return fail(backTo, parsedItems.problem);
  // Switching a job to a lot booking clears its rows below.
  const items = booking.type === "lot" ? [] : parsedItems.items;

  const supabase = await createClient();
  const problem = crossFieldProblem(
    parsed.data, items,
    booking.type === "standard" && await hasItemMaster(supabase, session.tenantId),
    booking,
  );
  if (problem) return fail(backTo, problem);

  const existing = await loadOrder(supabase, id.data);
  if (!existing) return fail(LIST, "That job could not be found.");

  if (existing.status === "cancelled") {
    return fail(`/orders/${id.data}`, "This job was cancelled, so it can no longer be edited.");
  }
  // A completed job is the record of work already handed over. It stays editable
  // — a wrong quantity found afterwards is real — but only for the role that
  // carries that kind of correction.
  if (existing.status === "completed" && !can(session.role, "orders.manage")) {
    return fail(`/orders/${id.data}`,
      "This job is completed. Ask a manager if something recorded on it needs correcting.");
  }
  // Changing the workflow under a job that has already been dispatched would
  // leave it in a state its own status does not allow.
  if (!parsed.data.delivery_required && existing.status === "out_for_delivery") {
    // Carried back as a delivery: reopening it as the pickup just refused would
    // only be refused again.
    return fail(carryAnswers(`/orders/${id.data}/edit`, { ...answersFromForm(formData), delivery: true, collect: null }),
      "This job is already out for delivery, so it cannot become a customer pickup.");
  }

  // The customer is posted by the form and written back, so an edit is another
  // door onto the same mistake creation had: `.eq("tenant_id")` because RLS does
  // not narrow a platform admin to one laundry (0019).
  const { data: customer } = await supabase
    .from("customers").select("id")
    .eq("tenant_id", session.tenantId)
    .eq("id", parsed.data.customer_id)
    .is("deleted_at", null)
    .maybeSingle<{ id: string }>();
  if (!customer) {
    // As in createOrder: everything but the customer comes back.
    return fail(carryAnswers(`/orders/${id.data}/edit`, { ...answersFromForm(formData), customer: null }),
      "That customer could not be found — please select one from the list.");
  }

  // The stored time of day is carried over, so correcting the received *date*
  // does not move an 8am drop-off to whenever the correction was made.
  const composed = receivedInstant(parsed.data.received_date, existing.received_at);
  // The form carries the date and the time to the minute, so an edit that left
  // the date alone writes back the stored instant exactly — seconds and all —
  // rather than a value a few seconds off that would read as a change.
  const unchanged = Math.floor(Date.parse(composed) / 60_000)
    === Math.floor(Date.parse(existing.received_at) / 60_000);
  const received = unchanged ? existing.received_at : composed;
  // A *change* to a future day is refused (brief 1.5); a job that already
  // carries one (LJ00031) can still be edited without touching it, which is
  // what 0055's trigger allows too — it is reported, not rewritten.
  if (!unchanged && receivedInFuture(received)) {
    return fail(backTo, RECEIVED_IN_FUTURE_MESSAGE);
  }

  // A completed job whose received date moves (2026-11-24). The simplified
  // workflow completed it *as at* its received instant, so the completion date —
  // which decides the billing period and the draft it sits on — moves with it.
  // `receivedDateMove` is the rule; this is the reading it needs and the draft it
  // may have to change.
  const completion = existing.status === "completed" && !unchanged
    ? await planCompletionMove(supabase, session, id.data, existing.received_at, received)
    : { ok: true as const, completedAt: null, moveFrom: null };
  if (!completion.ok) return fail(backTo, completion.error);

  const deliveryAddress = await resolveDeliveryAddress(supabase, session.tenantId, parsed.data);
  const row = {
    ...toRow(parsed.data, deliveryAddress, received),
    // Its stored lot price stays as it was booked; 0066's trigger recomputes
    // the totals from it if the count changed.
    ...bookingColumns(booking),
    ...(completion.completedAt ? { completed_at: completion.completedAt } : {}),
  };

  const { data: before } = await supabase
    .from("laundry_orders")
    .select(
      "priority, assigned_to, delivery_required, expected_delivery_date, " +
      "expected_collection_date, delivery_address, received_at, booking_type, lot_count",
    )
    .eq("tenant_id", session.tenantId)
    .eq("id", id.data)
    .maybeSingle<Record<string, unknown>>();

  const { error } = await supabase
    .from("laundry_orders")
    .update(row)
    .eq("id", id.data)
    // RLS already scopes this; the filter states the intent, as elsewhere.
    .eq("tenant_id", session.tenantId);
  if (error) return fail(backTo, describeDbError(error));

  // A lot booking has no item rows, and the function below refuses an empty list
  // on purpose. Calling it for one failed every edit of a lot job after its
  // details had saved, which also skipped the move to another period's draft.
  const { error: itemsError } = booking.type === "lot"
    ? await supabase.from("laundry_order_items").delete()
        .eq("tenant_id", session.tenantId).eq("order_id", id.data)
    : await supabase.rpc("save_laundry_order_items", { p_order_id: id.data, p_items: items });
  // The item swap is atomic in Postgres, so a failure here leaves the previous
  // laundry list exactly as it was — the parent edit is what is now ahead of it.
  if (itemsError) {
    return fail(backTo,
      `The job details were saved but the laundry list was not: ${describeDbError(itemsError)}`);
  }

  // Its period changed, so its charges go to the draft for the new one: off the
  // old draft (which is rebuilt without it) and placed again, the way approval
  // places a job. Both are the existing routines, so this cannot bill it twice.
  let moved = "";
  if (completion.moveFrom) {
    const removed = await removeJobFromDraft(supabase, session, completion.moveFrom.invoiceId, id.data);
    if (!removed.ok) {
      // Still on the old draft, so its completion date goes back with it: a job
      // billed on November's draft must not say it was finished in December.
      const { error: restoreError } = await supabase
        .from("laundry_orders").update({ completed_at: completion.previousCompletedAt })
        .eq("tenant_id", session.tenantId).eq("id", id.data);
      return fail(`/orders/${id.data}`,
        `Job ${existing.order_number} was updated, but it could not be taken off `
        + `${completion.moveFrom.invoiceNumber} (${removed.error}), so `
        + (restoreError
          ? `its completion date could not be put back either (${describeDbError(restoreError)}) — check it before issuing.`
          : "it stays there with its completion date unchanged."));
    }
    const placement = (await placeApprovedJobs(supabase, session, [id.data])).get(id.data);
    moved = placement?.kind === "placed"
      ? ` It moved from ${removed.invoiceNumber} to ${placement.invoiceNumber}`
        + `${placement.period ? ` (${placement.period})` : ""}.`
      : ` It came off ${removed.invoiceNumber} but could not be placed on the right draft`
        + ` (${placement?.kind === "failed" ? placement.reason : "nothing was invoiced"})`
        + " — it is waiting in Awaiting invoice.";
    revalidatePath("/invoices/drafts");
    revalidatePath("/invoices/awaiting");
  }

  await logOrderActivity(supabase, session, id.data, {
    activity_type: "updated",
    previous: before ?? null,
    next: {
      priority: row.priority,
      assigned_to: row.assigned_to,
      delivery_required: row.delivery_required,
      expected_delivery_date: row.expected_delivery_date,
      expected_collection_date: row.expected_collection_date,
      delivery_address: row.delivery_address,
      received_at: row.received_at,
      ...(completion.completedAt ? { completed_at: completion.completedAt } : {}),
      items: items.length,
      booking_type: row.booking_type,
      lot_count: row.lot_count,
    },
  });
  await recordAudit(session, {
    entity: "laundry_order", entityId: id.data, action: "update",
    summary: existing.order_number,
  });

  revalidatePath(LIST);
  revalidatePath(`/orders/${id.data}`);
  return done(`/orders/${id.data}`, `Job ${existing.order_number} updated.${moved}`);
}

type CompletionPlan =
  | {
      ok: true; completedAt: string | null;
      moveFrom: { invoiceId: string; invoiceNumber: string } | null;
      /** What `completed_at` was, so a failed draft move can put it back. */
      previousCompletedAt?: string | null;
    }
  | { ok: false; error: string };

/**
 * What a new received date does to a completed job: whether the completion date
 * follows it, and whether its charges must move to another period's draft.
 * Reads only; `updateOrder` does the writes. Every read names the tenant (§23).
 */
async function planCompletionMove(
  supabase: Awaited<ReturnType<typeof createClient>>,
  session: { tenantId: string; role: Parameters<typeof can>[0] },
  orderId: string, previousReceivedAt: string, receivedAt: string,
): Promise<CompletionPlan> {
  const { data: job } = await supabase
    .from("laundry_orders")
    .select("completed_at, delivered_at, collected_at, billing_status, customer_id")
    .eq("tenant_id", session.tenantId)
    .eq("id", orderId)
    .maybeSingle<{
      completed_at: string | null; delivered_at: string | null; collected_at: string | null;
      billing_status: string | null; customer_id: string;
    }>();
  if (!job) return { ok: false, error: "That job could not be found." };

  const move = receivedDateMove({
    status: "completed",
    previousReceivedAt, receivedAt,
    completedAt: job.completed_at,
    handoverRecorded: Boolean(job.delivered_at || job.collected_at),
    billingStatus: job.billing_status,
  });
  if (move.kind === "refuse") return { ok: false, error: move.reason };
  if (move.kind !== "carry") return { ok: true, completedAt: null, moveFrom: null };
  if (job.billing_status !== "invoice_generated") {
    return { ok: true, completedAt: move.completedAt, moveFrom: null };
  }

  // On an invoice: find it. A void one has released the job already.
  const { data: links } = await supabase
    .from("invoice_source_jobs")
    .select("invoice_id")
    .eq("tenant_id", session.tenantId)
    .eq("order_id", orderId);
  const ids = (links ?? []).map((link) => link.invoice_id as string);
  const { data: invoices } = ids.length === 0 ? { data: [] } : await supabase
    .from("invoices")
    .select("id, invoice_number, status, period_start, period_end")
    .eq("tenant_id", session.tenantId)
    .in("id", ids)
    .neq("status", "void");
  const invoice = (invoices ?? [])[0] as {
    id: string; invoice_number: string; status: string;
    period_start: string | null; period_end: string | null;
  } | undefined;
  if (!invoice) return { ok: true, completedAt: move.completedAt, moveFrom: null };

  if (invoice.status !== "draft") {
    return {
      ok: false,
      error: `This job is on ${invoice.invoice_number}, which has been issued, so its received date `
        + "cannot change the month it was billed in. Void that invoice first.",
    };
  }
  // A per-job draft has no period to be wrong about.
  if (!invoice.period_start || !invoice.period_end) {
    return { ok: true, completedAt: move.completedAt, moveFrom: null };
  }

  const { data: customer } = await supabase
    .from("customers")
    .select("billing_method")
    .eq("tenant_id", session.tenantId)
    .eq("id", job.customer_id)
    .maybeSingle<{ billing_method: string | null }>();
  const current: BillingPeriod = { start: invoice.period_start, end: invoice.period_end };
  const next = billingPeriodFor(customer?.billing_method, toZonedDate(move.completedAt));
  if (samePeriod(current, next)) return { ok: true, completedAt: move.completedAt, moveFrom: null };

  if (!can(session.role, "invoices.write")) {
    return {
      ok: false,
      error: `That date moves the job from ${describePeriod(current)} to another billing period, `
        + `and it is on ${invoice.invoice_number}. Ask somebody who manages invoices to make this change.`,
    };
  }
  return {
    ok: true, completedAt: move.completedAt,
    moveFrom: { invoiceId: invoice.id, invoiceNumber: invoice.invoice_number },
    previousCompletedAt: job.completed_at,
  };
}

/* ----------------------------------------------------------- status moves */

const statusSchema = z.object({
  id: z.string().uuid(),
  status: z.string().refine(isOrderStatus, "That is not a job status."),
  note: optionalText,
});

/**
 * The plain status moves, which since the status track landed means **any stage
 * this job can be at**, in either direction — not just the next one.
 *
 * Two targets are still refused here and are not an oversight. `completed`
 * records who handed the laundry over and when, so it belongs to `completeOrder`
 * and can never be reached by posting `status=completed` at this action;
 * `assigned` captures a round and a delivery date, so it belongs to
 * `assignJobToDriver` and posting it here would create exactly the row the
 * constraints forbid — an Assigned job with no assignment. `cancelled` likewise
 * carries a reason.
 *
 * Everything else is `checkTransition`'s to decide, and it is the same rule the
 * track drew the step with and the same rule `guard_laundry_order_transition`
 * enforces underneath. The button is a courtesy; this and the trigger are the
 * boundary.
 */
export async function advanceOrder(formData: FormData): Promise<void> {
  const session = await assertCapability("orders.status");
  const parsed = statusSchema.safeParse(toObject(formData));
  if (!parsed.success) return fail(LIST, firstIssue(parsed.error));

  const target = parsed.data.status as OrderStatus;
  const detail = `/orders/${parsed.data.id}`;
  if (STAGE_CONTROLS[target].via !== "jump") {
    return fail(detail, STAGE_CONTROLS[target].where
      ?? "Use the delivery, collection or cancel action for that step.");
  }

  const supabase = await createClient();
  const existing = await loadOrder(supabase, parsed.data.id);
  if (!existing) return fail(LIST, "That job could not be found.");

  const allowed = checkTransition(existing.status, target, existing.delivery_required);
  if (!allowed.ok) return fail(detail, allowed.reason);

  // Who may make *this* move, source and target together — the second half is
  // what stops the status control being a back door around Remove Assignment.
  // Sending a job out is a management override of the round's own Start Route;
  // pulling one back off a round un-books a call somebody planned. Checked here
  // as well as drawn on the track, because the step is a courtesy and this is
  // the guard.
  for (const capability of capabilitiesForMove(existing.status, target)) {
    if (can(session.role, capability)) continue;
    if (capability === "orders.manage") {
      return fail(detail,
        "Jobs go out when the round starts its route. Ask a manager if this one needs "
        + "sending out from the office.");
    }
    return fail(detail,
      "Taking this job off its round un-books a call somebody planned, so your role cannot "
      + `move it to ${ORDER_STATUS_LABELS[target].toLowerCase()}. Ask dispatch, or use `
      + "Remove Assignment on the job's Delivery card.");
  }

  // A job pulled back into the plant leaves its call on the round, and a run
  // that has lost its second stop must not read 1, 3, 4 on the round's phone —
  // so the same tidy-up Remove Assignment does runs here, from the same helper.
  // Read before the write, because the trigger clears `stop_id` with it.
  const offTheRound = leavesTheRound(existing.status, target);
  const strandedStop = offTheRound ? existing.stop_id : null;

  const { error } = await supabase
    .from("laundry_orders")
    .update({ status: target })
    .eq("id", parsed.data.id)
    .eq("tenant_id", session.tenantId);
  if (error) return fail(detail, describeDbError(error));

  if (strandedStop) await retireStopIfEmpty(supabase, session, strandedStop);

  await logOrderActivity(supabase, session, parsed.data.id, {
    activity_type: "status_changed",
    previous: { status: existing.status },
    next: { status: target },
    note: parsed.data.note ?? null,
  });
  await recordAudit(session, {
    entity: "laundry_order", entityId: parsed.data.id, action: "status_change",
    summary: `${existing.order_number}: ${existing.status} → ${target}`,
  });

  // Ready means assigned (brief 2.2): a delivery job whose customer has a round
  // goes onto it now, through the same assignment routine a person would use.
  // Never fails the move — the job is Ready whatever this makes of it.
  const autoAssigned = target === "ready_for_delivery"
    ? await autoAssignOnReady(supabase, session, parsed.data.id)
    : null;

  revalidatePath(LIST);
  revalidatePath(detail);
  // A status move can now take a job off a round, so the round's own day and the
  // driver's copy of the job are stale as well. Same set `removeJobAssignment`
  // refreshes, for the same reason.
  if (offTheRound || autoAssigned?.state === "assigned") {
    revalidatePath("/my-runs");
    revalidatePath(`/my-runs/jobs/${parsed.data.id}`);
  }
  return done(detail,
    `Job ${existing.order_number} is now ${ORDER_STATUS_LABELS[target].toLowerCase()}.`
    + (autoAssigned ? autoAssignSentence(autoAssigned) : ""));
}

/* ------------------------------------------------------------- completion */

const completionSchema = z.object({
  id: z.string().uuid(),
  completed_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Please select a valid date."),
  completed_time: requiredTime,
  handled_by: z.string().uuid("Please choose who handled it."),
  note: optionalText,
});

/**
 * "Marked as delivered" and "marked as collected" are the same transition told
 * from the two ends of the job, so they share one action and differ only in
 * which columns they stamp. Which one is legal is decided by the job's own
 * `delivery_required`, never by which button was pressed.
 */
export async function completeOrder(formData: FormData): Promise<void> {
  const session = await assertCapability("orders.status");
  const parsed = completionSchema.safeParse(toObject(formData));
  if (!parsed.success) {
    const id = formData.get("id");
    return fail(typeof id === "string" ? `/orders/${id}` : LIST, firstIssue(parsed.error));
  }
  const detail = `/orders/${parsed.data.id}`;

  const supabase = await createClient();
  const existing = await loadOrder(supabase, parsed.data.id);
  if (!existing) return fail(LIST, "That job could not be found.");

  // The write itself lives in `lib/orders/complete.ts`, shared with the driver's
  // own "mark delivered" on My Runs — one implementation of finishing a job,
  // two guards in front of it. `dispatchIfNeeded` is deliberately not passed
  // here: at the counter, a delivery job still sitting at "ready" means somebody
  // forgot to record that the van left, and that is worth being told about.
  const result = await completeLaundryOrder(supabase, session, existing, {
    at: toInstant(parsed.data.completed_date, parsed.data.completed_time),
    handledBy: parsed.data.handled_by,
    note: parsed.data.note ?? null,
    // In the simplified workflow a delivery job already finished on the shelf
    // may be marked delivered from there (0065). This is a real handover — who
    // and when are on the form — so it is recorded as one.
    simplified: await laundryWorkflow(supabase, session.tenantId) === "simplified",
  });
  if (!result.ok) return fail(detail, result.error);
  const { delivered } = result;

  await recordAudit(session, {
    entity: "laundry_order", entityId: parsed.data.id, action: "status_change",
    summary: `${existing.order_number} ${delivered ? "delivered" : "collected"}`,
  });

  revalidatePath(LIST);
  revalidatePath(detail);
  revalidatePath("/invoices/awaiting");
  // What the automatic pricing made of it (brief 1.3) — said only to somebody
  // who may read a price. The counter's own role does not hold `billing.read`.
  // Auto-approved (brief 2.3) replaces "check and approve it", which would then be untrue.
  const priced = !can(session.role, "billing.read") || !result.pricing
    ? ""
    : result.approval?.state === "approved"
      ? autoApproveSentence(result.approval)
      : autoPriceSentence(result.pricing);
  return done(detail,
    `Job ${existing.order_number} ${delivered ? "delivered" : "collected"} and completed.${priced}`);
}

/* ---------------------------------------------------------------- cancel */

export async function cancelOrder(formData: FormData): Promise<void> {
  const session = await assertCapability("orders.manage");
  const parsed = z.object({
    id: z.string().uuid(),
    cancellation_reason: optionalText,
  }).safeParse(toObject(formData));
  if (!parsed.success) return fail(LIST, firstIssue(parsed.error));
  const detail = `/orders/${parsed.data.id}`;

  const supabase = await createClient();
  const existing = await loadOrder(supabase, parsed.data.id);
  if (!existing) return fail(LIST, "That job could not be found.");

  const allowed = checkTransition(existing.status, "cancelled", existing.delivery_required);
  if (!allowed.ok) return fail(detail, allowed.reason);

  // The row stays, with everything on it. Cancelling is a state, not a delete.
  const { error } = await supabase
    .from("laundry_orders")
    .update({
      status: "cancelled",
      cancelled_at: new Date().toISOString(),
      cancellation_reason: parsed.data.cancellation_reason ?? null,
    })
    .eq("id", parsed.data.id)
    .eq("tenant_id", session.tenantId);
  if (error) return fail(detail, describeDbError(error));

  await logOrderActivity(supabase, session, parsed.data.id, {
    activity_type: "cancelled",
    previous: { status: existing.status },
    next: { status: "cancelled" },
    note: parsed.data.cancellation_reason ?? null,
  });
  await recordAudit(session, {
    entity: "laundry_order", entityId: parsed.data.id, action: "status_change",
    summary: `${existing.order_number} cancelled`,
  });

  revalidatePath(LIST);
  revalidatePath(detail);
  return done(detail, `Job ${existing.order_number} cancelled. Nothing was deleted.`);
}

/* -------------------------------------------------------------- assignment */

/** The one-field version of the edit form, for handing a job to someone. */
export async function assignOrder(formData: FormData): Promise<void> {
  const session = await assertCapability("orders.write");
  const parsed = z.object({
    id: z.string().uuid(),
    assigned_to: optionalUuid,
  }).safeParse(toObject(formData));
  if (!parsed.success) return fail(LIST, firstIssue(parsed.error));
  const detail = `/orders/${parsed.data.id}`;

  const supabase = await createClient();
  const existing = await loadOrder(supabase, parsed.data.id);
  if (!existing) return fail(LIST, "That job could not be found.");
  if (existing.status === "cancelled") {
    return fail(detail, "This job was cancelled, so it cannot be assigned.");
  }

  const { data: before } = await supabase
    .from("laundry_orders").select("assigned_to")
    .eq("tenant_id", session.tenantId)
    .eq("id", parsed.data.id)
    .maybeSingle<{ assigned_to: string | null }>();

  const { error } = await supabase
    .from("laundry_orders")
    .update({ assigned_to: parsed.data.assigned_to ?? null })
    .eq("id", parsed.data.id)
    .eq("tenant_id", session.tenantId);
  if (error) return fail(detail, describeDbError(error));

  await logOrderActivity(supabase, session, parsed.data.id, {
    activity_type: "assigned",
    previous: { assigned_to: before?.assigned_to ?? null },
    next: { assigned_to: parsed.data.assigned_to ?? null },
  });

  revalidatePath(detail);
  return done(detail, parsed.data.assigned_to ? "Job reassigned." : "Job unassigned.");
}

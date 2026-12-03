import { notFound, redirect } from "next/navigation";
import { requireCapability } from "@/lib/auth/context";
import { createClient } from "@/lib/supabase/server";
import { can } from "@/lib/roles";
import { Notice, PageContainer, PageHeader } from "@/components/ui";
import { createCustomer } from "@/app/(app)/customers/actions";
import type { LaundryOrder, LaundryOrderItem } from "@/lib/db/types";
import { updateOrder } from "../../actions";
import { loadJobFormData } from "../../form-data";
import { JobForm } from "../../job-form";
import { loadStandardLotPrice } from "@/lib/orders/lot-price";
import { loadCustomerRateCard } from "@/lib/items/rate-cards";

export const metadata = { title: "Edit job" };
export const dynamic = "force-dynamic";

/**
 * The same form as creation, filled in. Two doors are shut before it renders:
 * a cancelled job is history and cannot be edited at all, and a completed one
 * needs `orders.manage` — correcting a job after the customer has walked out
 * with it is a supervisor's job, not a counter one. Both are re-checked in
 * `updateOrder`, which is where it actually matters.
 */
export default async function EditJobPage({
  params, searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    customer?: string; received?: string; due?: string; collect?: string; delivery?: string;
    via?: string; picked?: string; collector?: string; rows?: string;
    booking?: string; lots?: string; lotnotes?: string;
  }>;
}) {
  const { id } = await params;
  // Set when the customer quick-create has just returned, and when a rejected
  // `updateOrder` is coming back with the customer still chosen; see JobForm.
  const {
    customer, received, due, collect, delivery, via, picked, collector, rows, booking, lots, lotnotes,
  } = await searchParams;
  const session = await requireCapability("orders.write");

  const supabase = await createClient();
  const [{ data: order }, { data: items }] = await Promise.all([
    supabase.from("laundry_orders").select("*").eq("id", id).maybeSingle<LaundryOrder>(),
    supabase.from("laundry_order_items")
      .select("id, order_id, item_id, item_type, custom_description, quantity_type, exact_quantity, bag_count, estimated_quantity, notes, ownership")
      .eq("order_id", id).order("created_at")
      .returns<LaundryOrderItem[]>(),
  ]);

  if (!order) notFound();
  if (order.status === "cancelled") redirect(`/orders/${id}`);
  if (order.status === "completed" && !can(session.role, "orders.manage")) redirect(`/orders/${id}`);

  // The lot price beside Number of Lots, for a role that may read prices: the
  // price this booking was taken at, or — for a job not yet booked by the lot —
  // the laundry's standard price today (0067), which is what switching it over
  // would fix.
  let lotPrice: { unitPriceExGst: number; gstRate: number } | null = null;
  if (can(session.role, "pricing.read")) {
    const [{ data: stored }, standard, rateCard] = await Promise.all([
      supabase.from("laundry_order_lot_prices").select("unit_price_ex_gst, gst_rate")
        .eq("tenant_id", session.tenantId).eq("order_id", id)
        .maybeSingle<{ unit_price_ex_gst: number | string; gst_rate: number | string }>(),
      loadStandardLotPrice(supabase, session.tenantId),
      // A job not yet booked by the lot would be booked at its customer's card's
      // lot price where the card sets one (0068) — the same rule as the trigger.
      loadCustomerRateCard(supabase, session.tenantId, order.customer_id),
    ]);
    lotPrice = stored
      ? { unitPriceExGst: Number(stored.unit_price_ex_gst), gstRate: Number(stored.gst_rate) }
      : { unitPriceExGst: rateCard.card?.lotPriceExGst ?? standard.unitPriceExGst, gstRate: standard.gstRate };
  }

  const { customers, catalogue, drivers, staff } =
    await loadJobFormData(customer ?? order.customer_id, order.assigned_to ?? undefined);

  return (
    <PageContainer width="form">
      <PageHeader
        back={{ href: `/orders/${id}`, label: `Back to ${order.order_number}` }}
        title={`Edit ${order.order_number}`}
        description="Change what was taken in, when it is due, and who is on it."
      />

      {order.status === "completed" ? (
        <div className="mb-5">
          <Notice tone="warning" title="This job is already completed">
            You are correcting a finished job. The change is recorded in its activity
            trail with your name on it.
          </Notice>
        </div>
      ) : null}

      <JobForm
        action={updateOrder}
        customerAction={createCustomer}
        customers={customers}
        catalogue={catalogue}
        drivers={drivers}
        staff={staff}
        order={order}
        items={items ?? []}
        defaultCustomerId={customer}
        defaultReceivedDate={received}
        defaultDueDate={due}
        defaultCollectDate={collect}
        defaultDelivery={delivery}
        defaultReceivedVia={via}
        defaultPickupDate={picked}
        defaultPickupDriverId={collector}
        defaultRows={rows}
        defaultBooking={booking}
        defaultLots={lots}
        defaultLotNotes={lotnotes}
        lotPrice={lotPrice}
        returnPath={`/orders/${id}/edit`}
      />
    </PageContainer>
  );
}

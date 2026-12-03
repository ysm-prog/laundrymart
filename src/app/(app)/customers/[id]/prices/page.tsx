import { notFound, redirect } from "next/navigation";
import { requireCapability } from "@/lib/auth/context";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/**
 * A customer's prices — since 0068, their rate card.
 *
 * This used to be a price list of the customer's own, a second way of pricing
 * one customer beside the usual list. Rate cards replaced it (decision 1 of
 * docs/REQUIREMENTS-RATE-CARDS-AND-MULTI-JOB.md): the two customers who had own
 * prices were moved onto cards of their own by the migration. The address is
 * kept because it is linked from the customer page and may be bookmarked; it
 * now forwards to the card the customer is on, or to Standard when they are on
 * none.
 */
export default async function CustomerPricesPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireCapability("pricing.read");
  const supabase = await createClient();
  // §23: named by tenant, so another laundry's customer is a 404, not a redirect.
  const { data: customer } = await supabase
    .from("customers").select("id, rate_card_id")
    .eq("tenant_id", session.tenantId).eq("id", id)
    .maybeSingle<{ id: string; rate_card_id: string | null }>();
  if (!customer) notFound();
  redirect(customer.rate_card_id ? `/invoices/rate-cards/${customer.rate_card_id}` : "/invoices/prices");
}

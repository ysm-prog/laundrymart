import type { SupabaseClient } from "@supabase/supabase-js";
import type { RateCardPriceRow } from "@/lib/domain/laundry-billing";

/**
 * The rate card a customer is on (0068), and its prices.
 *
 * One read shared by everything that turns an item into money for a customer —
 * the pricer (`priceItemsForCustomer`), the pickers (`attachListPrices`) and the
 * customer's own price screen — so "what does this customer pay for TW?" has one
 * answer across all three. A second copy of this read is how a screen and the
 * pricer come to disagree.
 *
 * **Both reads name the tenant** (§23): `is_member()` is true of every laundry
 * for a platform admin, and this feeds the frozen job charge.
 *
 * Degrades to "no card" rather than throwing. A caller who may not read prices
 * (RLS: `can_read_pricing()`) gets no rows, which is exactly what they got
 * before rate cards existed. The completion pricer runs on the service role and
 * sees the card whoever finished the job.
 */
export async function loadCustomerRateCard(
  supabase: SupabaseClient,
  tenantId: string,
  customerId: string | null,
): Promise<{ card: { id: string; name: string } | null; rows: RateCardPriceRow[] }> {
  if (!customerId) return { card: null, rows: [] };

  const { data: customer } = await supabase
    .from("customers")
    .select("rate_card_id")
    .eq("tenant_id", tenantId)
    .eq("id", customerId)
    .maybeSingle<{ rate_card_id: string | null }>();
  const cardId = customer?.rate_card_id ?? null;
  if (!cardId) return { card: null, rows: [] };

  const [{ data: card }, { data: rows }] = await Promise.all([
    supabase.from("rate_cards").select("id, name")
      .eq("tenant_id", tenantId).eq("id", cardId)
      .maybeSingle<{ id: string; name: string }>(),
    supabase.from("rate_card_prices").select("item_id, unit_price, bag_price, taxable")
      .eq("tenant_id", tenantId).eq("rate_card_id", cardId)
      .returns<RateCardPriceRow[]>(),
  ]);

  // A card this caller cannot read is no card to them, prices and all.
  if (!card) return { card: null, rows: [] };
  return { card, rows: rows ?? [] };
}

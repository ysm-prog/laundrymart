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
): Promise<{ card: CustomerRateCard | null; rows: RateCardPriceRow[] }> {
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
    supabase.from("rate_cards").select("id, code, name, is_active, lot_price_ex_gst")
      .eq("tenant_id", tenantId).eq("id", cardId)
      .maybeSingle<{ id: string; code: string; name: string; is_active: boolean;
                     lot_price_ex_gst: number | string | null }>(),
    supabase.from("rate_card_prices").select("item_id, unit_price, bag_price, rental_price, taxable")
      .eq("tenant_id", tenantId).eq("rate_card_id", cardId)
      .returns<RateCardPriceRow[]>(),
  ]);

  // A card this caller cannot read is no card to them, prices and all.
  if (!card) return { card: null, rows: [] };
  return { card: toCustomerRateCard(card), rows: rows ?? [] };
}

/** A customer's card as the screens and the lot pricer need it. */
export type CustomerRateCard = {
  id: string; code: string; name: string;
  /** A deactivated card still prices the customers already on it (decision 3). */
  isActive: boolean;
  /** The card's lot price excluding GST, or null where the laundry's own applies. */
  lotPriceExGst: number | null;
};

function toCustomerRateCard(row: {
  id: string; code: string; name: string; is_active: boolean; lot_price_ex_gst: number | string | null;
}): CustomerRateCard {
  const lot = row.lot_price_ex_gst === null ? NaN : Number(row.lot_price_ex_gst);
  return {
    id: row.id, code: row.code, name: row.name, isActive: row.is_active,
    lotPriceExGst: Number.isFinite(lot) && lot > 0 ? lot : null,
  };
}

/**
 * Which card a customer is on, for **showing its name** on Take a Laundry
 * (requirement 2.4) to whoever is taking the laundry in — the counter included,
 * who cannot read prices and therefore cannot read `rate_cards` through RLS.
 *
 * Read on the service-role client because a card's *name* is not a price; the
 * lot price comes back only when `includePrices` says the caller may see it.
 * **Both reads name the tenant from the session** (§2: the admin client always
 * filters `tenant_id`), so a customer id from another laundry resolves to null.
 */
export async function customerRateCardForIntake(
  admin: SupabaseClient, tenantId: string, customerId: string, includePrices: boolean,
): Promise<CustomerRateCard | null> {
  const { data: customer } = await admin
    .from("customers").select("rate_card_id")
    .eq("tenant_id", tenantId).eq("id", customerId)
    .maybeSingle<{ rate_card_id: string | null }>();
  if (!customer?.rate_card_id) return null;
  const { data: card } = await admin
    .from("rate_cards").select("id, code, name, is_active, lot_price_ex_gst")
    .eq("tenant_id", tenantId).eq("id", customer.rate_card_id)
    .maybeSingle<{ id: string; code: string; name: string; is_active: boolean;
                   lot_price_ex_gst: number | string | null }>();
  if (!card) return null;
  const view = toCustomerRateCard(card);
  return includePrices ? view : { ...view, lotPriceExGst: null };
}

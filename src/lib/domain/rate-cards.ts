/**
 * Rate cards (0068): the rules with no database in sight.
 *
 * A rate card is a named laundry price list — "Salon rates", "Hotel rates" —
 * priced by item code and assigned to as many customers as it fits. It sits
 * between a customer's own price and the usual list; the resolution itself is
 * `itemPriceListFor` / `buildItemPriceRows`, beside the rest of the price rules.
 * This module holds what the forms need: reading a name and notes the way the
 * table's check constraints will, so the refusal is a sentence and not a 23514.
 */

export const RATE_CARD_NAME_MAX = 80;
export const RATE_CARD_NOTES_MAX = 500;

export type RateCardInput = { name: string; notes: string | null };

export function readRateCardForm(
  rawName: FormDataEntryValue | null,
  rawNotes: FormDataEntryValue | null,
): { ok: true; value: RateCardInput } | { ok: false; error: string } {
  // Inner runs of spaces collapse, so "Salon  rates" and "Salon rates" are one
  // name to a person and one name to the unique index (which trims and folds case).
  const name = String(rawName ?? "").trim().replace(/\s+/g, " ");
  if (!name) return { ok: false, error: "Give the rate card a name, such as “Salon rates”." };
  if (name.length > RATE_CARD_NAME_MAX) {
    return { ok: false, error: `Keep the name to ${RATE_CARD_NAME_MAX} characters.` };
  }
  const notes = String(rawNotes ?? "").trim();
  if (notes.length > RATE_CARD_NOTES_MAX) {
    return { ok: false, error: `Keep the notes to ${RATE_CARD_NOTES_MAX} characters.` };
  }
  return { ok: true, value: { name, notes: notes || null } };
}

/**
 * What deleting a card does, said before it is done. Deleting is allowed —
 * nothing already priced moves, because an approved job's charge is frozen —
 * but the customers on it go back to the usual prices, and that is worth naming.
 */
export function rateCardDeleteConsequence(name: string, customers: number, prices: number): string {
  const who = customers === 0
    ? "No customer is on it."
    : `${customers === 1 ? "1 customer goes" : `${customers} customers go`} back to your usual prices.`;
  const what = prices === 0 ? "" : ` Its ${prices === 1 ? "1 price is" : `${prices} prices are`} deleted.`;
  return `“${name}” is removed.${what} ${who} Jobs already approved keep the price they were approved at.`;
}

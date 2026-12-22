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

export type RateCardInput = { name: string; description: string | null };

/** The status filter's values on the Rate cards list (requirement 2.9). */
export const RATE_CARD_STATUSES = ["active", "inactive"] as const;

/**
 * A search box's text, made safe to put inside a PostgREST `or=(…)` filter.
 * Commas, parentheses, quotes and backslashes are filter syntax there, and `%`
 * and `_` are LIKE wildcards; all are dropped rather than escaped, because
 * nobody searches a rate card name for them. Null for an empty search.
 */
export function orSearchTerm(raw: string | null | undefined): string | null {
  const cleaned = String(raw ?? "").replace(/[,()"'\\%_*]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80);
  return cleaned || null;
}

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
    return { ok: false, error: `Keep the description to ${RATE_CARD_NOTES_MAX} characters.` };
  }
  return { ok: true, value: { name, description: notes || null } };
}

/**
 * What deactivating a card does, said before it is done (decision 3). The
 * customers already on it keep being priced from it; it just cannot be chosen
 * for anybody new. Nothing already priced moves either way.
 */
export function rateCardDeactivateConsequence(name: string, customers: number): string {
  const who = customers === 0
    ? "No customer is on it."
    : `${customers === 1 ? "The 1 customer" : `The ${customers} customers`} already on it keep these prices until you move them to another card.`;
  return `“${name}” can no longer be chosen for a customer. ${who}`;
}

/**
 * Why a card cannot be deleted, or null when it can (0072). The same two reasons
 * `guard_rate_card_delete` refuses for, so the pop-up says it before the press.
 */
export function rateCardDeleteBlock(customers: number, firstUsedAt: string | null): string | null {
  if (customers > 0) {
    return `${customers === 1 ? "1 customer is" : `${customers} customers are`} on this card. Move them to another rate card first, or deactivate this one.`;
  }
  if (firstUsedAt) {
    return "This card has been used to price jobs for invoicing, so it is kept with your billing records. Deactivate it instead, and it can no longer be chosen.";
  }
  return null;
}

/**
 * The warning before saving prices on a card several customers share
 * (requirement 2.6). Null when only one customer (or none) is affected —
 * a confirm for a change nobody else feels teaches people to click through it.
 */
export function sharedCardWarning(customers: number): string | null {
  if (customers < 2) return null;
  return `This card is used by ${customers} customers. Saving changes the price of every job priced for all ${customers} of them from now on. Jobs already priced keep their price.`;
}

/**
 * The name a duplicate is offered under: "Salon rates (copy)", or "(copy 2)"
 * and on while that is taken — so pressing Duplicate never fails on the
 * unique name, and the operator renames it to what it is for.
 */
export function duplicateName(source: string, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  const base = source.trim().slice(0, RATE_CARD_NAME_MAX - 10);
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? `${base} (copy)` : `${base} (copy ${n})`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} (copy ${Date.now()})`.slice(0, RATE_CARD_NAME_MAX);
}

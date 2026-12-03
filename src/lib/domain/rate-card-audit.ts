/**
 * The audit of a rate card price save (requirement 2.12): every code whose
 * price changed, with what it was and what it became. Who and when are on the
 * audit row itself.
 *
 * Pure, so the rule "what counts as a change" is tested rather than buried in
 * the action: a save that posts the same numbers back records nothing, a code
 * cleared records its old price going to blank ("Standard"), and a new code
 * records blank becoming its price.
 */

export type StoredCardPrice = {
  item_id: string;
  unit_price: number | string | null;
  bag_price: number | string | null;
  rental_price?: number | string | null;
  taxable: boolean;
};

export type PostedCardPrice = {
  itemId: string;
  unitPrice: number;
  bagPrice: number | null;
  rentalPrice: number | null;
  taxable: boolean;
};

/** One side of a change. Null = no price on the card, so Standard applies. */
export type CardPriceSnapshot = {
  unit: number; bag: number | null; rental: number | null; taxable: boolean;
} | null;

export type CardPriceChange = { item: string; from: CardPriceSnapshot; to: CardPriceSnapshot };

const num = (value: number | string | null | undefined): number | null => {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

function fromStored(row: StoredCardPrice | undefined): CardPriceSnapshot {
  if (!row) return null;
  return { unit: num(row.unit_price) ?? 0, bag: num(row.bag_price), rental: num(row.rental_price), taxable: row.taxable };
}

function same(a: CardPriceSnapshot, b: CardPriceSnapshot): boolean {
  if (a === null || b === null) return a === b;
  return a.unit === b.unit && a.bag === b.bag && a.rental === b.rental && a.taxable === b.taxable;
}

export function priceChanges(
  stored: readonly StoredCardPrice[],
  posted: readonly PostedCardPrice[],
  cleared: readonly string[],
  labels: ReadonlyMap<string, string> = new Map(),
): CardPriceChange[] {
  const byItem = new Map(stored.map((row) => [row.item_id, row]));
  const changes: CardPriceChange[] = [];
  for (const entry of posted) {
    const from = fromStored(byItem.get(entry.itemId));
    const to: CardPriceSnapshot = {
      unit: entry.unitPrice, bag: entry.bagPrice, rental: entry.rentalPrice, taxable: entry.taxable,
    };
    if (!same(from, to)) changes.push({ item: labels.get(entry.itemId) ?? entry.itemId, from, to });
  }
  for (const itemId of cleared) {
    const from = fromStored(byItem.get(itemId));
    if (from) changes.push({ item: labels.get(itemId) ?? itemId, from, to: null });
  }
  return changes;
}

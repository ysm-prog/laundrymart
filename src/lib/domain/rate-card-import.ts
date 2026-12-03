/**
 * Importing rate cards from a spreadsheet (requirement 2.11), with no database
 * in sight.
 *
 * The layout is the one the client's own example uses — item codes down the
 * side, one column per card:
 *
 *   Item code , Salon rates , Hotel rates , Hotel rates (rental)
 *   TW        , 0.25        , 0.30        , 0.35
 *   BT        , 2.00        , 2.50        ,
 *   LOT       , 35          , 45          ,
 *
 * - A column headed "<card> (rental)" is that card's rental price.
 * - The row coded `LOT` (or "Laundry by Lot") is each card's **lot price,
 *   excluding GST** — the convention of the lot price setting (0067). Every
 *   other price is GST-inclusive, the convention of every list price (0043).
 * - A **blank cell changes nothing**. An import adds and corrects prices; it
 *   never clears one, because a blank in a spreadsheet is as often "not filled
 *   in" as "remove".
 * - A card named in the header that does not exist yet is **created**; one that
 *   does (by name, ignoring case and spaces) has its prices updated.
 *
 * The same plan is computed in the browser for the dry run and again on the
 * server from the raw text before anything is written, so the preview cannot be
 * forged into the import.
 */

import { RATE_CARD_NAME_MAX } from "./rate-cards";
import { MAX_LOT_PRICE } from "./lot-booking";

export const MAX_IMPORT_CARDS = 500;
export const MAX_IMPORT_BYTES = 900_000;
const LOT_CODES = new Set(["lot", "laundry by lot", "lots"]);
const RENTAL_SUFFIX = /\s*\(rental\)\s*$/i;

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. A BOM is dropped. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^﻿/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
      continue;
    }
    if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
}

const normal = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();

/** A money cell: blank is null, "$1.50" is 1.5, anything else is "invalid". */
function readCell(raw: string | undefined): number | null | "invalid" {
  const text = String(raw ?? "").trim().replace(/^\$/, "").replace(/,/g, "");
  if (text === "") return null;
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return "invalid";
  return Number(text);
}

export type ImportCardPlan = {
  name: string;
  /** The existing card this column updates, or null for a card to create. */
  existingId: string | null;
  /** item id → the prices posted for it (only the fields the sheet filled in). */
  prices: Map<string, { unit?: number; rental?: number }>;
  /** Excluding GST, from the LOT row; undefined when the row is blank or absent. */
  lotPriceExGst?: number;
};

export type ImportPlan = {
  cards: ImportCardPlan[];
  /** Codes in the sheet that are not in the item list — skipped, and said. */
  unknownCodes: string[];
  /** Problems that stop the import: a bad number, a duplicated code, a bad header. */
  errors: string[];
  /** How many price cells the import would write. */
  cellCount: number;
};

export function planRateCardImport(
  rows: readonly (readonly string[])[],
  context: {
    items: ReadonlyArray<{ id: string; item_code: string | null }>;
    cards: ReadonlyArray<{ id: string; name: string }>;
  },
): ImportPlan {
  const errors: string[] = [];
  const unknownCodes: string[] = [];
  if (rows.length < 2) {
    return { cards: [], unknownCodes, errors: ["The file needs a header row and at least one item code."], cellCount: 0 };
  }

  const header = rows[0]!;
  const byCode = new Map(context.items
    .filter((item) => item.item_code)
    .map((item) => [normal(item.item_code!), item.id]));
  const existing = new Map(context.cards.map((card) => [normal(card.name), card.id]));

  // Each column after the first: which card, and whether it is the rental price.
  const columns: Array<{ card: string; rental: boolean } | null> = [null];
  const cardsByKey = new Map<string, ImportCardPlan>();
  for (let c = 1; c < header.length; c++) {
    const raw = header[c]!.trim();
    if (!raw) { columns.push(null); continue; }
    const rental = RENTAL_SUFFIX.test(raw);
    const name = raw.replace(RENTAL_SUFFIX, "").trim().replace(/\s+/g, " ");
    if (!name || name.length > RATE_CARD_NAME_MAX) {
      errors.push(`Column ${c + 1}: a card name must be 1 to ${RATE_CARD_NAME_MAX} characters.`);
      columns.push(null);
      continue;
    }
    const key = normal(name);
    const already = columns.some((col) => col && normal(col.card) === key && col.rental === rental);
    if (already) {
      errors.push(`“${raw}” appears twice in the header.`);
      columns.push(null);
      continue;
    }
    columns.push({ card: name, rental });
    if (!cardsByKey.has(key)) {
      cardsByKey.set(key, { name, existingId: existing.get(key) ?? null, prices: new Map() });
    }
  }
  if (cardsByKey.size === 0) errors.push("The header names no rate card. Put a card name above each column of prices.");
  if (cardsByKey.size > MAX_IMPORT_CARDS) {
    errors.push(`One import can carry up to ${MAX_IMPORT_CARDS} cards; this file has ${cardsByKey.size}. Split it.`);
  }

  const seenCodes = new Set<string>();
  let cellCount = 0;
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]!;
    const code = String(row[0] ?? "").trim();
    if (!code) continue;
    const key = normal(code);
    if (seenCodes.has(key)) { errors.push(`Item code ${code} appears on more than one row.`); continue; }
    seenCodes.add(key);
    const isLot = LOT_CODES.has(key);
    const itemId = isLot ? null : byCode.get(key);
    if (!isLot && !itemId) { unknownCodes.push(code); continue; }

    for (let c = 1; c < columns.length; c++) {
      const column = columns[c];
      if (!column) continue;
      const value = readCell(row[c]);
      if (value === null) continue;
      if (value === "invalid") {
        errors.push(`${code}, ${header[c]!.trim()}: “${row[c]!.trim()}” is not a price. Use a number like 2.50.`);
        continue;
      }
      const plan = cardsByKey.get(normal(column.card))!;
      if (isLot) {
        if (column.rental) continue;
        if (value <= 0 || value > MAX_LOT_PRICE) {
          errors.push(`LOT, ${column.card}: a lot price must be more than $0 and at most $${MAX_LOT_PRICE}.`);
          continue;
        }
        plan.lotPriceExGst = value;
        cellCount++;
        continue;
      }
      const entry = plan.prices.get(itemId!) ?? {};
      if (column.rental) entry.rental = value; else entry.unit = value;
      plan.prices.set(itemId!, entry);
      cellCount++;
    }
  }

  return { cards: [...cardsByKey.values()], unknownCodes, errors, cellCount };
}

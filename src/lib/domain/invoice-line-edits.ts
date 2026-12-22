/**
 * Adjusting the lines on a draft invoice, and keeping the adjustment.
 *
 * Pure: the browser composes with it, the server action re-checks with it, and
 * `rebuildJobLines` carries edits forward with it. An edit belongs to one
 * invoice. The job's frozen charges, the price lists and the rate cards are
 * never written by any of this.
 */
import { z } from "zod";
import { round2 } from "@/lib/domain/pricing";
import { chargeBaseDescription, type InvoiceLineDraft } from "@/lib/domain/invoice-consolidation";

export type LineValues = { quantity: number; unit_price: number; amount: number };

/** What `save_invoice_line_edits` (0071) reads: the new values, and those on the page they replace. */
export type LineEdit = LineValues & {
  id: string; was_quantity: number; was_unit_price: number; was_amount: number;
};

/* ------------------------------------------------------------- composing */

/** The three boxes on a line, as typed. */
export type LineBoxes = { quantity: string; unit_price: string; amount: string };

export function boxesFor(line: LineValues): LineBoxes {
  return {
    quantity: String(Number(line.quantity)),
    unit_price: Number(line.unit_price).toFixed(2),
    amount: Number(line.amount).toFixed(2),
  };
}

/** A number somebody typed: digits with at most two decimals, or null. */
export function readFigure(text: string): number | null {
  const trimmed = text.trim();
  if (!/^(\d+\.?\d{0,2}|\.\d{1,2})$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return value <= MAX_FIGURE ? value : null;
}

const MAX_FIGURE = 1_000_000;

/**
 * One box changed; the others follow. Quantity and price give the amount. A typed
 * amount gives the price, to the cent, and is itself kept exactly: $100 over 3 is
 * $33.33 each and still bills $100.
 */
export function editBox(boxes: LineBoxes, field: keyof LineBoxes, text: string): LineBoxes {
  const next = { ...boxes, [field]: text };
  const quantity = readFigure(next.quantity);
  if (field === "amount") {
    const amount = readFigure(text);
    if (amount !== null && quantity) next.unit_price = round2(amount / quantity).toFixed(2);
    return next;
  }
  const price = readFigure(next.unit_price);
  if (quantity !== null && price !== null) next.amount = round2(quantity * price).toFixed(2);
  return next;
}

/** What the boxes say, or the sentence for what is wrong with them. */
export function readBoxes(boxes: LineBoxes): { ok: true; values: LineValues } | { ok: false; error: string } {
  const quantity = readFigure(boxes.quantity);
  const unit_price = readFigure(boxes.unit_price);
  const amount = readFigure(boxes.amount);
  if (quantity === null) return { ok: false, error: "Enter a quantity, like 12 or 1.5." };
  if (unit_price === null) return { ok: false, error: "Enter a unit price, like 0.44." };
  if (amount === null) return { ok: false, error: "Enter an amount, like 25.00." };
  if (quantity === 0 && amount > 0) return { ok: false, error: "A quantity of 0 cannot have an amount." };
  return { ok: true, values: { quantity, unit_price, amount } };
}

export function sameValues(a: LineValues, b: LineValues): boolean {
  return Number(a.quantity) === Number(b.quantity)
    && Number(a.unit_price) === Number(b.unit_price)
    && Number(a.amount) === Number(b.amount);
}

/* --------------------------------------------------------- the posted edits */

const figure = z.number().finite().min(0).max(MAX_FIGURE)
  .refine((value) => Math.abs(value - round2(value)) < 1e-9, "Use up to two decimal places");

const editSchema = z.object({
  id: z.string().uuid(),
  quantity: figure, unit_price: figure, amount: figure,
  was_quantity: z.number(), was_unit_price: z.number(), was_amount: z.number(),
}).refine((edit) => edit.quantity > 0 || edit.amount === 0, "A quantity of 0 cannot have an amount");

/**
 * Read the hidden field. The price is re-derived where it does not produce the
 * amount, so a posted line can never state a price unrelated to what it bills.
 */
export function parseLineEdits(raw: unknown): { ok: true; edits: LineEdit[] } | { ok: false; error: string } {
  let json: unknown;
  try { json = JSON.parse(String(raw ?? "")); } catch { json = null; }
  const parsed = z.array(editSchema).min(1).max(500).safeParse(json);
  if (!parsed.success) {
    return { ok: false, error: "Those changes could not be read, so nothing was saved. Check each quantity, price and amount." };
  }
  if (new Set(parsed.data.map((edit) => edit.id)).size !== parsed.data.length) {
    return { ok: false, error: "The same line was sent twice, so nothing was saved." };
  }
  return {
    ok: true,
    edits: parsed.data.map((edit) => (
      edit.quantity > 0 && round2(edit.quantity * edit.unit_price) !== edit.amount
        ? { ...edit, unit_price: round2(edit.amount / edit.quantity) }
        : edit)),
  };
}

/* --------------------------------------------- carrying one through a rebuild */

export type AdjustedLine = LineValues & {
  id: string;
  generated_quantity: number; generated_unit_price: number; generated_amount: number;
  item_id: string | null; gl_account_id: string | null; laundry_order_id: string | null;
  charge_type: string; taxable: boolean; description: string;
};

export type CarriedLine = InvoiceLineDraft & {
  generated_quantity: number | null;
  generated_unit_price: number | null;
  generated_amount: number | null;
};

/**
 * A generated line can say its count in words ("LJ00004 — Sheets × 40"). Once the
 * quantity beside it is changed those words are wrong, so they come off.
 */
export function describeAdjusted(description: string, quantity: number, was: number): string {
  return Number(quantity) === Number(was) ? description : chargeBaseDescription(description);
}

/** The name a line carries without its job number or its count. */
const plainName = (text: string) => chargeBaseDescription(text.replace(/^LJ\d+ — /, ""));

function isSameLine(line: InvoiceLineDraft, was: AdjustedLine): boolean {
  if (line.charge_type !== was.charge_type || line.taxable !== was.taxable
      || (line.source_item_id ?? null) !== was.item_id
      || Number(line.unit_price) !== Number(was.generated_unit_price)) return false;
  if (line.jobId === was.laundry_order_id) return true;
  // One side spans several jobs: the same item's line, which another job has
  // joined or left. Two *different* single jobs are two different pieces of work,
  // so one's discount never lands on the other.
  if (line.jobId !== null && was.laundry_order_id !== null) return false;
  return Boolean(was.item_id) || plainName(line.description) === plainName(was.description);
}

/**
 * Put earlier adjustments back onto freshly derived lines.
 *
 * The price adjusted is the price for that line on this invoice, so work joining
 * it later is billed at it too. A quantity adjusted is a *correction*: 100 cut to
 * 95 stays five fewer when another job brings the line to 150. An adjustment
 * whose line is gone, because its job was taken off, goes with it.
 */
export function carryAdjustments(
  lines: readonly InvoiceLineDraft[], adjusted: readonly AdjustedLine[],
): CarriedLine[] {
  const waiting = [...adjusted];
  const take = (match: (was: AdjustedLine) => boolean) => {
    const index = waiting.findIndex(match);
    return index < 0 ? null : waiting.splice(index, 1)[0]!;
  };
  // Exact account and wording first, so two like lines each keep their own edit;
  // then without them, because re-coding a line changes its account.
  const found = lines.map((line) => take((was) => isSameLine(line, was)
    && line.gl_account_id === was.gl_account_id && line.description === was.description));

  return lines.map((line, index) => {
    const was = found[index] ?? take((one) => isSameLine(line, one));
    if (!was) return { ...line, generated_quantity: null, generated_unit_price: null, generated_amount: null };

    const unmoved = Number(line.quantity) === Number(was.generated_quantity)
      && Number(line.amount) === Number(was.generated_amount);
    const quantity = unmoved ? Number(was.quantity)
      : Math.max(0, round2(line.quantity + Number(was.quantity) - Number(was.generated_quantity)));
    // An amount typed by hand carries its own exact rate; otherwise the price does.
    const exact = round2(Number(was.quantity) * Number(was.unit_price)) === Number(was.amount);
    const rate = exact || Number(was.quantity) === 0
      ? Number(was.unit_price) : Number(was.amount) / Number(was.quantity);
    return {
      ...line,
      description: describeAdjusted(line.description, quantity, line.quantity),
      quantity,
      unit_price: Number(was.unit_price),
      amount: unmoved ? Number(was.amount) : round2(quantity * rate),
      generated_quantity: line.quantity,
      generated_unit_price: line.unit_price,
      generated_amount: line.amount,
    };
  });
}

/* ------------------------------------------------------------- reading back */

type MaybeAdjusted = Partial<LineValues> & {
  generated_quantity?: number | null; generated_unit_price?: number | null; generated_amount?: number | null;
};

/** Whether anything on the invoice differs from the jobs behind it, and how. */
export function adjustmentsOn(lines: readonly MaybeAdjusted[]): { any: boolean; quantity: boolean } {
  const changed = lines.filter((line) => line.generated_quantity != null);
  return {
    any: changed.length > 0,
    quantity: changed.some((line) => Number(line.quantity) !== Number(line.generated_quantity)),
  };
}

/**
 * The rate to state beside an amount. Normally the unit price; where the amount
 * was set by hand and the cent price does not produce it, the rate to four places,
 * so the customer's three figures agree.
 */
export function statedUnitPrice(line: LineValues): number {
  const quantity = Number(line.quantity);
  const price = Number(line.unit_price);
  const amount = Number(line.amount);
  if (quantity === 0 || round2(quantity * price) === round2(amount)) return price;
  return Math.round((amount / quantity) * 10_000) / 10_000;
}

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  adjustmentsOn, boxesFor, carryAdjustments, describeAdjusted, editBox, parseLineEdits, readBoxes, readFigure,
  statedUnitPrice, type AdjustedLine,
} from "../invoice-line-edits";
import { jobInvoiceLines, type ChargeEntry, type InvoiceLineDraft } from "../invoice-consolidation";
import { buildInvoicePayload, payloadTotal } from "@/lib/xero/invoice-payload";

const ID = "11111111-1111-4111-8111-111111111111";
const boxes = { quantity: "100", unit_price: "0.44", amount: "44.00" };

describe("editing a line", () => {
  it("recalculates the amount from quantity or price", () => {
    expect(editBox(boxes, "quantity", "95")).toEqual({ quantity: "95", unit_price: "0.44", amount: "41.80" });
    expect(editBox(boxes, "unit_price", "0.40").amount).toBe("40.00");
  });

  it("keeps a typed amount exactly and works the price back from it", () => {
    expect(editBox({ ...boxes, quantity: "3" }, "amount", "100"))
      .toEqual({ quantity: "3", unit_price: "33.33", amount: "100" });
  });

  it("leaves the others alone while a box is unfinished", () => {
    expect(editBox(boxes, "quantity", "")).toEqual({ ...boxes, quantity: "" });
    expect(readBoxes({ ...boxes, quantity: "" }).ok).toBe(false);
    expect(readBoxes({ quantity: "0", unit_price: "1.00", amount: "5.00" }).ok).toBe(false);
  });

  it("reads plain figures of up to two decimals and nothing else", () => {
    expect([readFigure("1.5"), readFigure(".5"), readFigure("12."), readFigure(" 7 ")]).toEqual([1.5, 0.5, 12, 7]);
    for (const bad of ["", ".", "-1", "1.555", "1e3", "abc", "2000000"]) expect(readFigure(bad)).toBeNull();
  });

  it("opens on the saved figures", () => {
    expect(boxesFor({ quantity: 1.5, unit_price: 44, amount: 66 }))
      .toEqual({ quantity: "1.5", unit_price: "44.00", amount: "66.00" });
  });
});

describe("the posted edits", () => {
  const edit = { id: ID, quantity: 95, unit_price: 0.44, amount: 41.8, was_quantity: 100, was_unit_price: 0.44, was_amount: 44 };
  const post = (...edits: unknown[]) => parseLineEdits(JSON.stringify(edits));

  it("reads what the editor posts", () => expect(post(edit)).toEqual({ ok: true, edits: [edit] }));

  it("never keeps a price unrelated to the amount", () => {
    const read = post({ ...edit, quantity: 3, unit_price: 5, amount: 100 });
    expect(read.ok && read.edits[0]!.unit_price).toBe(33.33);
  });

  it("refuses junk, negatives, a third decimal, nothing, and one line twice", () => {
    expect(parseLineEdits("nope").ok).toBe(false);
    expect(parseLineEdits(null).ok).toBe(false);
    expect(post().ok).toBe(false);
    expect(post({ ...edit, amount: -1 }).ok).toBe(false);
    expect(post({ ...edit, quantity: 1.555 }).ok).toBe(false);
    expect(post(edit, edit).ok).toBe(false);
  });
});

/* A towel charge on a job, frozen at $0.44. */
function towels(job: string, quantity: number, item: string | null = "towel"): ChargeEntry {
  return {
    job: { id: job, orderNumber: `LJ0000${job}`, date: "2026-12-01" },
    charge: {
      description: `Towels × ${quantity}`, charge_type: "wash_only", quantity, unit_price: 0.44,
      amount: Math.round(quantity * 44) / 100, taxable: true, source_item_id: item,
      source_agreement_id: null, source_laundry_item_type: item ? null : "towels", gl_account_id: "acc",
    },
  };
}
function levy(job: string): ChargeEntry {
  const entry = towels(job, 1, null);
  return { ...entry, charge: { ...entry.charge, description: "Fuel", charge_type: "fuel_levy", unit_price: 5, amount: 5, source_laundry_item_type: null } };
}
function adjust(line: InvoiceLineDraft, to: { quantity?: number; unit_price?: number; amount: number }): AdjustedLine {
  return {
    id: ID, quantity: line.quantity, unit_price: line.unit_price, ...to,
    generated_quantity: line.quantity, generated_unit_price: line.unit_price, generated_amount: line.amount,
    item_id: line.source_item_id, gl_account_id: line.gl_account_id, laundry_order_id: line.jobId,
    charge_type: line.charge_type, taxable: line.taxable, description: line.description,
  };
}

describe("keeping an adjustment when the draft is rebuilt", () => {
  const [first] = jobInvoiceLines([towels("1", 100)]);

  it("is unchanged by a rebuild that changes nothing", () => {
    const [line] = carryAdjustments([first!], [adjust(first!, { unit_price: 0.4, amount: 40 })]);
    expect(line).toMatchObject({ quantity: 100, unit_price: 0.4, amount: 40, generated_unit_price: 0.44, generated_amount: 44 });
  });

  it.each([["an item", "towel"], ["a kind of laundry", null]])(
    "bills work that joins at the adjusted price (%s)", (_name, item) => {
      const [was] = jobInvoiceLines([towels("1", 100, item)]);
      const fresh = jobInvoiceLines([towels("1", 100, item), towels("2", 50, item)]);
      const [line] = carryAdjustments(fresh, [adjust(was!, { unit_price: 0.4, amount: 40 })]);
      expect(line).toMatchObject({ quantity: 150, unit_price: 0.4, amount: 60, generated_quantity: 150 });
    });

  it("keeps a quantity correction as a difference", () => {
    const fresh = jobInvoiceLines([towels("1", 100), towels("2", 50)]);
    const [line] = carryAdjustments(fresh, [adjust(first!, { quantity: 95, amount: 41.8 })]);
    expect(line).toMatchObject({ quantity: 145, amount: 63.8 });
  });

  it("keeps a hand-set amount to the cent, and its rate when work joins", () => {
    const [was] = jobInvoiceLines([towels("1", 3)]);
    const edit = adjust(was!, { unit_price: 33.33, amount: 100 });
    expect(carryAdjustments([was!], [edit])[0]!.amount).toBe(100);
    expect(carryAdjustments(jobInvoiceLines([towels("1", 3), towels("2", 3)]), [edit])[0]!.amount).toBe(200);
  });

  it("stops the wording stating a count that was changed", () => {
    expect(describeAdjusted("LJ00004 — Sheets × 40", 90, 40)).toBe("LJ00004 — Sheets");
    expect(describeAdjusted("LJ00004 — Sheets × 40", 40, 40)).toBe("LJ00004 — Sheets × 40");
    expect(carryAdjustments([first!], [adjust(first!, { quantity: 95, amount: 41.8 })])[0]!.description).toBe("LJ00001 — Towels");
  });

  it("survives the line being coded to another account", () => {
    const [line] = carryAdjustments([{ ...first!, gl_account_id: "other" }], [adjust(first!, { unit_price: 0.4, amount: 40 })]);
    expect(line).toMatchObject({ unit_price: 0.4, gl_account_id: "other" });
  });

  it("goes with its job, and never lands on another job's charge", () => {
    const [mine] = jobInvoiceLines([levy("1")]);
    const [other] = carryAdjustments(jobInvoiceLines([levy("2")]), [adjust(mine!, { unit_price: 3, amount: 3 })]);
    expect(other).toMatchObject({ unit_price: 5, amount: 5, generated_quantity: null });
    const both = carryAdjustments(jobInvoiceLines([levy("2"), levy("1")]), [adjust(mine!, { unit_price: 3, amount: 3 })]);
    expect(both.map((line) => line.amount)).toEqual([5, 3]);
  });
});

describe("what the customer and Xero are told", () => {
  const line = { quantity: 3, unit_price: 33.33, amount: 100 };

  it("states a rate that agrees with a hand-set amount", () => {
    expect(statedUnitPrice(line)).toBe(33.3333);
    expect(statedUnitPrice({ quantity: 100, unit_price: 0.44, amount: 44 })).toBe(0.44);
    expect(statedUnitPrice({ quantity: 0, unit_price: 0.44, amount: 0 })).toBe(0.44);
  });

  it("sends Xero the same total as the invoice", () => {
    const payload = buildInvoicePayload({
      invoice: { invoice_number: "INV1", issue_date: null, due_date: null, purchase_order_number: null, notes: null },
      customer: { business_name: "A", trading_name: null, billing_email: null, xero_contact_id: "x", xero_contact_name: null,
        billing_address_line1: null, billing_address_line2: null, billing_suburb: null, billing_state: null, billing_postcode: null },
      lines: [{ ...line, description: "Sheets", taxable: true },
        { description: "Towels", quantity: 100, unit_price: 0.44, amount: 44, taxable: true }],
    });
    expect(payloadTotal(payload)).toBe(144);
    expect(payload.LineItems).toMatchObject([
      { Quantity: 1, UnitAmount: 100, Description: "Sheets (quantity 3)" }, { Quantity: 100, UnitAmount: 0.44 }]);
  });

  it("knows whether the breakdown still matches", () => {
    expect(adjustmentsOn([{ quantity: 1 }])).toEqual({ any: false, quantity: false });
    expect(adjustmentsOn([{ quantity: 1, generated_quantity: 1 }])).toEqual({ any: true, quantity: false });
    expect(adjustmentsOn([{ quantity: 2, generated_quantity: 1 }])).toEqual({ any: true, quantity: true });
  });
});

describe("the seam between the editor and the action", () => {
  const read = (path: string) => readFileSync(`src/app/(app)/invoices/${path}`, "utf8");
  const action = read("actions.ts").split("export async function saveInvoiceLines")[1]!.split("export async function")[0]!;

  it("posts and reads the same fields", () => {
    for (const name of ["invoice_id", "lines"]) {
      expect(read("[id]/line-editor.tsx")).toContain(`name="${name}"`);
      expect(action).toContain(`formData.get("${name}")`);
    }
  });

  it("is gated, names its tenant, and writes nothing but the invoice's lines", () => {
    expect(action).toContain('assertCapability("invoices.write")');
    expect(action).toContain('.eq("tenant_id", session.tenantId)');
    expect(action).not.toMatch(/\.(update|insert|upsert|delete)\(/);
  });

  it("holds Issue back while there are unsaved changes", () => {
    expect(read("[id]/page.tsx")).toMatch(/<HoldWhileUnsaved note=[^>]+>\s*<IssueControl/);
  });
});

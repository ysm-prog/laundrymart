import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LOT_LINE_DESCRIPTION, LOT_PRICING_MODEL, MAX_LOTS, STANDARD_LOT_PRICE_EX_GST,
  bookingColumns, describeLots, lotChargeLine, lotPricing, readBookingForm, readLotCount, stepLots,
} from "@/lib/domain/lot-booking";
import { consolidateChargeLines, jobInvoiceLines, type ChargeEntry } from "@/lib/domain/invoice-consolidation";
import { cleanPricingVerdict } from "@/lib/domain/automation";
import { pricingSourceLabel } from "@/lib/domain/job-pricing";
import { summariseItems } from "@/lib/domain/laundry-orders";
import { answersFromForm, carriedBooking, carriedLots, carryAnswers } from "@/app/(app)/orders/carry";

const root = join(__dirname, "../../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

describe("the standard lot price", () => {
  it("is $40.00 excluding GST", () => {
    expect(STANDARD_LOT_PRICE_EX_GST).toBe(40);
  });

  it("is the same number the database fixes on a booking (0066)", () => {
    const sql = read("supabase/migrations/0066_laundry_by_lot.sql");
    const match = /function public\.standard_lot_price_ex_gst\(\)[\s\S]*?select ([\d.]+)::numeric/.exec(sql);
    expect(match?.[1]).toBeDefined();
    expect(Number(match![1])).toBe(STANDARD_LOT_PRICE_EX_GST);
  });
});

describe("lotPricing — the client's table", () => {
  it.each([
    [1, 40, 4, 44],
    [2, 80, 8, 88],
    [5, 200, 20, 220],
    [10, 400, 40, 440],
    [20, 800, 80, 880],
  ])("%i lots: $%i + $%i GST = $%i", (lots, ex, gst, inc) => {
    const price = lotPricing(lots, STANDARD_LOT_PRICE_EX_GST, 0.1);
    expect(price.unitPriceExGst).toBe(40);
    expect(price.totalExGst).toBe(ex);
    expect(price.gstAmount).toBe(gst);
    expect(price.totalIncGst).toBe(inc);
  });

  it("keeps the total as ex plus GST to the cent at a price that is not round", () => {
    const price = lotPricing(3, 33.33, 0.1);
    expect(price.totalExGst).toBe(99.99);
    expect(price.gstAmount).toBe(10);
    expect(price.totalIncGst).toBe(109.99);
  });
});

describe("readLotCount", () => {
  it("accepts a positive whole number", () => {
    expect(readLotCount("10")).toEqual({ ok: true, lots: 10 });
    expect(readLotCount(" 3 ")).toEqual({ ok: true, lots: 3 });
  });

  it.each(["0", "0.0", "-2", "-0.5", "1e3", "abc", "1,5", "1.5.5", "", "   ", "."])("refuses %j", (raw) => {
    expect(readLotCount(raw).ok).toBe(false);
  });

  it("refuses more than the database accepts", () => {
    expect(readLotCount(String(MAX_LOTS)).ok).toBe(true);
    expect(readLotCount(String(MAX_LOTS + 1)).ok).toBe(false);
  });
});

describe("part lots (0069, the client's request of 2026-12-18)", () => {
  it.each([
    ["0.5", 0.5], ["1.5", 1.5], ["2.5", 2.5], ["3.5", 3.5], ["0.25", 0.25], [".5", 0.5], ["1.50", 1.5], [" 2.5 ", 2.5],
  ])("accepts %j as %d lots", (raw, lots) => {
    expect(readLotCount(raw)).toEqual({ ok: true, lots });
  });

  it("refuses a third decimal place rather than rounding it", () => {
    const answer = readLotCount("0.555");
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error).toMatch(/two decimal places/);
  });

  it("says what is wrong with a negative count", () => {
    const answer = readLotCount("-0.5");
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error).toMatch(/negative/);
  });

  it.each([
    [0.5, 20, 2, 22],
    [1, 40, 4, 44],
    [1.5, 60, 6, 66],
    [2, 80, 8, 88],
    [2.5, 100, 10, 110],
    [3.5, 140, 14, 154],
  ])("%d lots: $%d + $%d GST = $%d", (lots, ex, gst, inc) => {
    const price = lotPricing(lots, STANDARD_LOT_PRICE_EX_GST, 0.1);
    expect(price.unitPriceExGst).toBe(40);
    expect(price.totalExGst).toBe(ex);
    expect(price.gstAmount).toBe(gst);
    expect(price.totalIncGst).toBe(inc);
  });

  it("is proportional at a rate card's own lot price too", () => {
    const price = lotPricing(1.5, 35, 0.1);
    expect(price.totalExGst).toBe(52.5);
    expect(price.gstAmount).toBe(5.25);
    expect(price.totalIncGst).toBe(57.75);
  });

  it("rounds the money to the cent the way the database does, at an awkward price", () => {
    // 0.25 × $33.33 = $8.3325 → $8.33; GST $0.83; total $9.16 — round(·, 2) in SQL.
    const price = lotPricing(0.25, 33.33, 0.1);
    expect(price.totalExGst).toBe(8.33);
    expect(price.gstAmount).toBe(0.83);
    expect(price.totalIncGst).toBe(9.16);
  });

  it("reads a part-lot booking off the form", () => {
    expect(readBookingForm({ booking_type: "lot", lot_count: "1.5", lot_notes: "" }))
      .toEqual({ ok: true, type: "lot", lots: 1.5, notes: null });
    expect(bookingColumns({ ok: true, type: "lot", lots: 0.5, notes: null }))
      .toEqual({ booking_type: "lot", lot_count: 0.5, lot_notes: null });
  });

  it("makes an invoice line for 1.5 lots at the inclusive unit price", () => {
    const stored = { unit_price_ex_gst: "40.00", gst_rate: "0.1000", total_ex_gst: "60.00", gst_amount: "6.00", total_inc_gst: "66.00" };
    const line = lotChargeLine(1.5, stored);
    expect(line.quantity).toBe(1.5);
    expect(line.unit_price).toBe(44);
    expect(line.amount).toBe(66);
    // A numeric count from PostgREST may arrive as a string.
    expect(lotChargeLine("1.5", stored).quantity).toBe(1.5);
  });

  it("merges a half lot and a lot and a half into two lots on a monthly draft", () => {
    const half = { unit_price_ex_gst: "40.00", gst_rate: "0.1000", total_ex_gst: "20.00", gst_amount: "2.00", total_inc_gst: "22.00" };
    const oneAndHalf = { ...half, total_ex_gst: "60.00", gst_amount: "6.00", total_inc_gst: "66.00" };
    const entries: ChargeEntry[] = [
      { job: { id: "a", orderNumber: "LJ00001", date: "2026-12-03" }, charge: lotChargeLine(0.5, half) },
      { job: { id: "b", orderNumber: "LJ00002", date: "2026-12-10" }, charge: lotChargeLine(1.5, oneAndHalf) },
    ];
    const lines = consolidateChargeLines(entries);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.quantity).toBe(2);
    expect(lines[0]!.amount).toBe(88);
  });

  it("is described the way the counter says it", () => {
    expect(describeLots(0.5)).toBe("0.5 lots");
    expect(describeLots(1.5)).toBe("1.5 lots");
    expect(describeLots("1")).toBe("1 lot");
    expect(describeLots("2.50")).toBe("2.5 lots");
    expect(summariseItems([], 2, { lotCount: 2.5 })).toBe("2.5 lots");
    expect(summariseItems([], 2, { lotCount: "0.5" })).toBe("0.5 lots");
  });

  it("steps half a lot at a time and never below half a lot", () => {
    expect(stepLots("", 1)).toBe("0.5");
    expect(stepLots("1", 1)).toBe("1.5");
    expect(stepLots("1.5", -1)).toBe("1");
    expect(stepLots("0.5", -1)).toBe("0.5");
    expect(stepLots("0.25", 1)).toBe("0.75");
    expect(stepLots("abc", -1)).toBe("0.5");
    expect(stepLots("0.1", 1)).toBe("0.6");
    expect(stepLots(String(MAX_LOTS), 1)).toBe(String(MAX_LOTS));
  });

  it("carries a refused part-lot count back as typed", () => {
    expect(carriedLots("1.5")).toBe("1.5");
    expect(carriedLots("0.555")).toBe("0.555");
    const path = carryAnswers("/orders/new", { booking: "lot", lots: "2.5" });
    expect(new URLSearchParams(path.split("?")[1]).get("lots")).toBe("2.5");
  });

  it("the form accepts decimals and steps by half a lot", () => {
    const form = read("src/app/(app)/orders/job-form.tsx");
    expect(form).toMatch(/name="lot_count"[\s\S]{0,200}step="any"[\s\S]{0,40}inputMode="decimal"/);
    expect(form).toMatch(/stepLots\(current, -1\)/);
    expect(form).not.toMatch(/name="lot_count"[\s\S]{0,200}step=\{1\}/);
  });

  it("the database column is numeric with a two-decimal check (0069)", () => {
    const sql = read("supabase/migrations/0069_fractional_lots.sql");
    expect(sql).toMatch(/alter column lot_count type numeric using/);
    expect(sql).toMatch(/lot_count = trunc\(lot_count, 2\)/);
  });
});

describe("readBookingForm", () => {
  it("is standard when the switch is off or the field is absent", () => {
    expect(readBookingForm({})).toEqual({ ok: true, type: "standard" });
    // A count left in a box must not turn a standard job into a lot booking.
    expect(readBookingForm({ booking_type: "standard", lot_count: "5" })).toEqual({ ok: true, type: "standard" });
  });

  it("reads a lot booking with its notes", () => {
    expect(readBookingForm({ booking_type: "lot", lot_count: "10", lot_notes: "  Two wet  " }))
      .toEqual({ ok: true, type: "lot", lots: 10, notes: "Two wet" });
    expect(readBookingForm({ booking_type: "lot", lot_count: "1", lot_notes: "" }))
      .toEqual({ ok: true, type: "lot", lots: 1, notes: null });
  });

  it("refuses a lot booking without a valid count", () => {
    expect(readBookingForm({ booking_type: "lot", lot_count: "0" }).ok).toBe(false);
    expect(readBookingForm({ booking_type: "lot" }).ok).toBe(false);
  });

  it("writes the three columns the check constraint expects", () => {
    expect(bookingColumns({ ok: true, type: "standard" }))
      .toEqual({ booking_type: "standard", lot_count: null, lot_notes: null });
    expect(bookingColumns({ ok: true, type: "lot", lots: 4, notes: "x" }))
      .toEqual({ booking_type: "lot", lot_count: 4, lot_notes: "x" });
  });
});

describe("the invoice line for lots", () => {
  const stored = { unit_price_ex_gst: "40.00", gst_rate: "0.1000", total_ex_gst: "400.00", gst_amount: "40.00", total_inc_gst: "440.00" };

  it("carries 10 lots at the GST-inclusive unit price, totalling the stored figure", () => {
    const line = lotChargeLine(10, stored);
    expect(line.description).toBe(LOT_LINE_DESCRIPTION);
    expect(line.quantity).toBe(10);
    expect(line.unit_price).toBe(44);
    expect(line.amount).toBe(440);
    expect(line.taxable).toBe(true);
    expect(line.pricing_model).toBe(LOT_PRICING_MODEL);
  });

  it("totals as $440.00 including $40.00 GST on the invoice (0043 extracts GST from within)", () => {
    const line = lotChargeLine(10, stored);
    // recalculate_invoice: total = sum of line amounts, tax = total × rate / (1 + rate).
    expect(line.amount).toBe(440);
    expect(Math.round(line.amount * 0.1 / 1.1 * 100) / 100).toBe(40);
  });

  it("is approved automatically like a rate — it is the price fixed on the booking", () => {
    expect(cleanPricingVerdict([lotChargeLine(10, stored)], 0)).toEqual({ clean: true });
  });

  it("is described as the standard lot price", () => {
    expect(pricingSourceLabel([lotChargeLine(10, stored)], null)).toBe("the standard lot price");
  });

  it("merges two jobs' lots into one line on a monthly draft", () => {
    const five = { ...stored, total_ex_gst: "200.00", gst_amount: "20.00", total_inc_gst: "220.00" };
    const entries: ChargeEntry[] = [
      { job: { id: "a", orderNumber: "LJ00001", date: "2026-11-03" }, charge: lotChargeLine(10, stored) },
      { job: { id: "b", orderNumber: "LJ00002", date: "2026-11-10" }, charge: lotChargeLine(5, five) },
    ];
    const lines = consolidateChargeLines(entries);
    expect(lines).toHaveLength(1);
    expect(lines[0]!.quantity).toBe(15);
    expect(lines[0]!.amount).toBe(660);
    expect(jobInvoiceLines(entries)[0]!.description).toBe(LOT_LINE_DESCRIPTION);
  });
});

describe("summaries", () => {
  it("say how many lots instead of 'No items'", () => {
    expect(summariseItems([], 2, { lotCount: 10 })).toBe("10 lots");
    expect(summariseItems([], 2, { lotCount: 1 })).toBe("1 lot");
    expect(summariseItems([])).toBe("No items");
    expect(describeLots(2)).toBe("2 lots");
  });
});

describe("a refused lot booking comes back as one", () => {
  it("carries the switch, the count and the notes", () => {
    const form = new FormData();
    form.set("booking_type", "lot");
    form.set("lot_count", "0");
    form.set("lot_notes", "Wet");
    const path = carryAnswers("/orders/new", answersFromForm(form));
    const query = new URLSearchParams(path.split("?")[1]);
    expect(carriedBooking(query.get("booking"))).toBe("lot");
    expect(carriedLots(query.get("lots"))).toBe("0");
    expect(query.get("lotnotes")).toBe("Wet");
  });

  it("carries a switch turned off, so an edited lot booking does not reopen as one", () => {
    const path = carryAnswers("/orders/x/edit", { booking: "standard", lots: "5" });
    expect(path).toBe("/orders/x/edit?booking=standard");
  });

  it("never carries anything but a short number as the count", () => {
    expect(carryAnswers("/orders/new", { booking: "lot", lots: "<b>" })).toBe("/orders/new?booking=lot");
    expect(carriedLots("12345")).toBeUndefined();
  });
});

describe("the seam between the form and the actions", () => {
  const form = read("src/app/(app)/orders/job-form.tsx");
  const actions = read("src/app/(app)/orders/actions.ts");

  it("posts the three fields readBookingForm reads", () => {
    expect(form).toMatch(/name="booking_type"/);
    expect(form).toMatch(/name="lot_count"/);
    expect(form).toMatch(/name="lot_notes"/);
  });

  it("is a switch, not a checkbox, labelled Laundry by Lot", () => {
    expect(form).toMatch(/<Switch id="laundry-by-lot" label="Laundry by Lot"/);
  });

  it("reads the booking in both createOrder and updateOrder, and never writes a price", () => {
    expect(actions.match(/readBookingForm\(toObject\(formData\)\)/g)).toHaveLength(2);
    expect(actions.match(/\.\.\.bookingColumns\(booking\)/g)).toHaveLength(2);
    expect(actions).not.toMatch(/laundry_order_lot_prices/);
  });

  it("never saves an empty item list for a lot booking, on create or on edit", () => {
    // The function refuses an empty list, so calling it for a lot job failed
    // every edit after the details had saved and skipped the draft move below.
    const calls = [...actions.matchAll(/([\s\S]{260})supabase\s*\.rpc\("save_laundry_order_items"/g)];
    expect(calls).toHaveLength(2);
    for (const call of calls) expect(call[1]).toMatch(/booking\.type === "lot"/);
  });
});

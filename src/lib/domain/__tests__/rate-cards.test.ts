import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { itemPriceListFor, type LaundryPriceRow, type RateCardPriceRow } from "../laundry-billing";
import { buildItemPriceRows, buildRateCardPriceRows, effectiveListPrice, priceRowHint } from "../laundry-prices";
import { priceJob } from "../job-pricing";
import type { OrderItemInput } from "../laundry-orders";
import {
  RATE_CARD_NAME_MAX, duplicateName, orSearchTerm, rateCardDeactivateConsequence, readRateCardForm,
  rateCardDeleteBlock, sharedCardWarning,
} from "../rate-cards";
import { priceChanges } from "../rate-card-audit";
import { parseCsv, planRateCardImport } from "../rate-card-import";
import { can, membershipRolesWith, ROLES } from "@/lib/roles";

const root = join(__dirname, "../../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const CUSTOMER = "cust-1";
const usual = (item_id: string, unit_price: number): LaundryPriceRow =>
  ({ customer_id: null, item_type: "towels", item_id, unit_price, bag_price: null, taxable: true });
const own = (item_id: string, unit_price: number): LaundryPriceRow =>
  ({ customer_id: CUSTOMER, item_type: "towels", item_id, unit_price, bag_price: null, taxable: true });
const card = (item_id: string, unit_price: number, bag_price: number | null = null,
              rental_price: number | null = null): RateCardPriceRow =>
  ({ item_id, unit_price, bag_price, rental_price, taxable: true });

describe("the rate card tier (0068): own price, then the card, then the usual price", () => {
  const rows = [usual("tw", 0.22), usual("gtw", 0.38), own("tw", 0.2), usual("bt", 1.1)];
  const cardRows = [card("tw", 0.25), card("gtw", 0.3), card("hand", 0.5)];
  const list = itemPriceListFor(CUSTOMER, rows, cardRows);

  it("keeps the customer's own price above their card", () => {
    expect(list.get("tw")).toMatchObject({ unitPrice: 0.2, source: "customer" });
  });

  it("prices from the card where they have no price of their own", () => {
    expect(list.get("gtw")).toMatchObject({ unitPrice: 0.3, source: "rate_card" });
  });

  it("prices a code only the card names", () => {
    expect(list.get("hand")).toMatchObject({ unitPrice: 0.5, source: "rate_card" });
  });

  it("falls back to the usual price where the card is silent", () => {
    expect(list.get("bt")).toMatchObject({ unitPrice: 1.1, source: "default" });
  });

  it("changes nothing for a customer on no card", () => {
    const none = itemPriceListFor(CUSTOMER, rows);
    expect(none.get("gtw")).toMatchObject({ unitPrice: 0.38, source: "default" });
    expect(none.has("hand")).toBe(false);
  });

  it("reaches a job's charge through priceJob, as an ordinary price-list line", () => {
    const item: OrderItemInput = { item_id: "gtw", item_type: "towels", quantity_type: "exact", exact_quantity: 100 };
    const result = priceJob({ items: [item], rateLines: [], itemPriceList: list });
    expect(result.unpriced).toHaveLength(0);
    // per_item, not a new pricing model: automatic approval already accepts it,
    // and the snapshot's check constraint is untouched.
    expect(result.lines[0]).toMatchObject({ unit_price: 0.3, amount: 30, pricing_model: "per_item" });
  });

  it("bills a bulk lot by the card's bag price", () => {
    const bagged = itemPriceListFor(CUSTOMER, [], [card("tw", 0.25, 12)]);
    const item: OrderItemInput = {
      item_id: "tw", item_type: "towels", quantity_type: "bulk_lot", exact_quantity: null, bag_count: 3,
    };
    const result = priceJob({ items: [item], rateLines: [], itemPriceList: bagged });
    expect(result.lines[0]).toMatchObject({ quantity: 3, unit_price: 12, pricing_model: "per_bag" });
  });
});

describe("the price screens show what a blank field would charge", () => {
  const items = [
    { id: "tw", item_code: "TW", name: "Towels" },
    { id: "gtw", item_code: "GTW", name: "Gym towels" },
  ];

  it("a customer on a card sees the card's price under a blank field", () => {
    const rows = buildItemPriceRows(items, [usual("tw", 0.22), usual("gtw", 0.38)], CUSTOMER, [card("gtw", 0.3)]);
    const gtw = rows.find((row) => row.item.id === "gtw")!;
    expect(gtw.price).toBeNull();
    expect(gtw.fallback?.unitPrice).toBe(0.3);
    expect(gtw.fallbackFrom).toBe("rate_card");
    expect(priceRowHint(gtw)).toBe("Rate card price $0.30");
    // and the pickers' live rate is the same number
    expect(effectiveListPrice(gtw)?.unitPrice).toBe(0.3);

    const tw = rows.find((row) => row.item.id === "tw")!;
    expect(tw.fallbackFrom).toBe("usual");
    expect(priceRowHint(tw)).toBe("Standard price $0.22");
  });

  it("the usual list is untouched by rate cards", () => {
    const rows = buildItemPriceRows(items, [usual("tw", 0.22)], null, [card("tw", 0.5)]);
    expect(rows[0]!.price?.unitPrice).toBe(0.22);
    expect(rows[0]!.fallback).toBeNull();
  });

  it("a card's own screen shows its price, with the usual price beneath", () => {
    const rows = buildRateCardPriceRows(items, [card("tw", 0.25)], [usual("tw", 0.22), own("gtw", 9)]);
    expect(rows[0]).toMatchObject({ price: { unitPrice: 0.25 }, fallback: { unitPrice: 0.22 } });
    // a customer's own row is not the usual price
    expect(rows[1]).toMatchObject({ price: null, fallback: null });
  });
});

describe("reading a rate card's name", () => {
  it("trims and collapses spaces, and treats empty notes as none", () => {
    expect(readRateCardForm("  Salon   rates ", "  ")).toEqual({ ok: true, value: { name: "Salon rates", description: null } });
  });

  it("refuses a blank name and an over-long one, in the database's own limits", () => {
    expect(readRateCardForm("   ", null).ok).toBe(false);
    expect(readRateCardForm("x".repeat(RATE_CARD_NAME_MAX), null).ok).toBe(true);
    expect(readRateCardForm("x".repeat(RATE_CARD_NAME_MAX + 1), null).ok).toBe(false);
    expect(read("supabase/migrations/0068_rate_cards.sql"))
      .toMatch(new RegExp(`char_length\\(btrim\\(name\\)\\) between 1 and ${RATE_CARD_NAME_MAX}`));
  });

  it("says what deactivating does: nobody new, the customers on it keep its prices", () => {
    expect(rateCardDeactivateConsequence("Salon rates", 3))
      .toBe("“Salon rates” can no longer be chosen for a customer. "
        + "The 3 customers already on it keep these prices until you move them to another card.");
    expect(rateCardDeactivateConsequence("Empty", 0)).toContain("No customer is on it.");
  });

  it("warns before saving a card two or more customers share, and only then (2.6)", () => {
    expect(sharedCardWarning(0)).toBeNull();
    expect(sharedCardWarning(1)).toBeNull();
    expect(sharedCardWarning(37)).toContain("used by 37 customers");
  });

  it("offers a duplicate a name nobody has taken", () => {
    expect(duplicateName("Salon rates", ["Salon rates"])).toBe("Salon rates (copy)");
    expect(duplicateName("Salon rates", ["Salon rates", "salon rates (COPY)"])).toBe("Salon rates (copy 2)");
    expect(duplicateName("x".repeat(80), []).length).toBeLessThanOrEqual(RATE_CARD_NAME_MAX);
  });

  it("makes a search box safe inside a PostgREST or-filter", () => {
    expect(orSearchTerm("  Glow, (Salon)  ")).toBe("Glow Salon");
    expect(orSearchTerm("100%_off*")).toBe("100 off");
    expect(orSearchTerm("   ")).toBeNull();
  });
});

describe("who may see and change rate cards", () => {
  const sql = read("supabase/migrations/0068_rate_cards.sql");

  it("is written by the pricing.write holders, in roles.ts and in 0068 alike", () => {
    const writers = membershipRolesWith("pricing.write").slice().sort();
    const listed = sql.match(/writers text := '\(select public\.has_role\(tenant_id, array\[([^\]]+)\]\)\)'/);
    expect(listed).not.toBeNull();
    expect(listed![1]!.split(",").map((r) => r.trim().replace(/'/g, "")).sort()).toEqual(writers);
  });

  it("is read on screen only by roles can_read_pricing() lets read it", () => {
    // A role that could open the screen and read zero rows would see a laundry
    // with no rate cards — the wrong answer looking like the right one.
    const pricing = read("supabase/migrations/0017_customer_pricing_billing.sql")
      .match(/function public\.can_read_pricing[\s\S]*?array\[([\s\S]*?)\]/)![1]!
      .split(",").map((r) => r.trim().replace(/'/g, ""));
    for (const role of ROLES) {
      if (role === "platform_admin") continue;
      if (can(role, "pricing.read")) expect(pricing).toContain(role);
    }
    expect(can("driver", "pricing.read")).toBe(false);
    expect(can("board", "pricing.read")).toBe(false);
  });

  it("puts the menu row behind pricing.read", () => {
    expect(read("src/lib/nav.ts"))
      .toMatch(/label: "Rate Card",\s+href: "\/invoices\/rate-cards",\s+icon: "rateCard",\s+capability: "pricing\.read"/);
  });
});

describe("the seams a form posts across", () => {
  it("the price table posts the card id the card's action reads", () => {
    expect(read("src/app/(app)/invoices/prices/item-price-table.tsx"))
      .toMatch(/name="rate_card_id" value=\{rateCardId\}/);
    expect(read("src/app/(app)/invoices/rate-cards/actions.ts")).toMatch(/formData\.get\("rate_card_id"\)/);
  });

  it("the customer's billing card posts the rate card the billing action saves", () => {
    expect(read("src/app/(app)/customers/[id]/billing-section.tsx")).toMatch(/name="rate_card_id"/);
    const action = read("src/app/(app)/customers/billing-actions.ts");
    expect(action).toMatch(/rate_card_id: optionalUuid/);
    expect(action).toMatch(/rate_card_id: parsed\.data\.rate_card_id \?\? null/);
  });

  it("every rate card write names the tenant (§23)", () => {
    const code = read("src/app/(app)/invoices/rate-cards/actions.ts").replace(/\/\/.*$|\/\*[\s\S]*?\*\//gm, "");
    const writes = [...code.matchAll(/\.from\("rate_card(?:s|_prices)"\)\s*\.(update|delete)\(/g)];
    expect(writes.length).toBeGreaterThan(0);
    for (const write of writes) {
      const tail = code.slice(write.index!, write.index! + 200);
      expect(tail).toMatch(/\.eq\("tenant_id", session\.tenantId\)/);
    }
  });
});

describe("rental laundry is charged the card's rental price (decision 9)", () => {
  const list = itemPriceListFor(CUSTOMER, [], [card("tw", 0.25, 12, 0.4)]);
  const row = (ownership: string | null, extra: Partial<OrderItemInput> = {}): OrderItemInput =>
    ({ item_id: "tw", item_type: "towels", quantity_type: "exact", exact_quantity: 10, ownership, ...extra });

  it("uses the rental price on a row marked rental", () => {
    expect(priceJob({ items: [row("rental")], rateLines: [], itemPriceList: list }).lines[0])
      .toMatchObject({ unit_price: 0.4, amount: 4 });
  });

  it("uses the piece price on own laundry, and on a row nobody marked", () => {
    expect(priceJob({ items: [row("own")], rateLines: [], itemPriceList: list }).lines[0]!.unit_price).toBe(0.25);
    expect(priceJob({ items: [row(null)], rateLines: [], itemPriceList: list }).lines[0]!.unit_price).toBe(0.25);
  });

  it("uses the piece price for rental where the card sets no rental price", () => {
    const plain = itemPriceListFor(CUSTOMER, [], [card("tw", 0.25)]);
    expect(priceJob({ items: [row("rental")], rateLines: [], itemPriceList: plain }).lines[0]!.unit_price).toBe(0.25);
  });

  it("keeps a bag rate a bag rate, rental or not", () => {
    const bagged = row("rental", { quantity_type: "bulk_lot", exact_quantity: null, bag_count: 2 });
    expect(priceJob({ items: [bagged], rateLines: [], itemPriceList: list }).lines[0])
      .toMatchObject({ unit_price: 12, quantity: 2 });
  });
});

describe("the audit of a price save records each changed code, before and after (2.12)", () => {
  const stored = [{ item_id: "tw", unit_price: "0.25", bag_price: null, rental_price: null, taxable: true },
                  { item_id: "bt", unit_price: "2.00", bag_price: null, rental_price: null, taxable: true }];
  const labels = new Map([["tw", "TW — Towels"], ["bt", "BT — Bath towel"], ["ht", "HT — Hand towel"]]);

  it("records a change, a new code and a cleared code, and nothing for a code posted unchanged", () => {
    const changes = priceChanges(stored, [
      { itemId: "tw", unitPrice: 0.3, bagPrice: null, rentalPrice: null, taxable: true },
      { itemId: "bt", unitPrice: 2, bagPrice: null, rentalPrice: null, taxable: true },
      { itemId: "ht", unitPrice: 1.2, bagPrice: null, rentalPrice: null, taxable: true },
    ], [], labels);
    expect(changes).toEqual([
      { item: "TW — Towels", from: { unit: 0.25, bag: null, rental: null, taxable: true },
        to: { unit: 0.3, bag: null, rental: null, taxable: true } },
      { item: "HT — Hand towel", from: null, to: { unit: 1.2, bag: null, rental: null, taxable: true } },
    ]);
    expect(priceChanges(stored, [], ["bt"], labels)).toEqual([
      { item: "BT — Bath towel", from: { unit: 2, bag: null, rental: null, taxable: true }, to: null },
    ]);
  });
});

describe("importing rate cards from a spreadsheet (2.11)", () => {
  const items = [{ id: "i-tw", item_code: "TW" }, { id: "i-bt", item_code: "BT" }];
  const cards = [{ id: "c-hotel", name: "Hotel rates" }];
  const plan = (csv: string) => planRateCardImport(parseCsv(csv), { items, cards });

  it("reads codes down the side and one card per column, creating new cards and updating old ones", () => {
    const result = plan("Item code,Salon rates,hotel RATES,Hotel rates (rental)\r\nTW,0.25,$0.30,0.35\nBT,2.00,2.50,\nLOT,35,45,\n");
    expect(result.errors).toEqual([]);
    expect(result.cellCount).toBe(7);
    const salon = result.cards.find((c) => c.name === "Salon rates")!;
    expect(salon.existingId).toBeNull();
    expect(salon.prices.get("i-tw")).toEqual({ unit: 0.25 });
    expect(salon.lotPriceExGst).toBe(35);
    const hotel = result.cards.find((c) => c.existingId === "c-hotel")!;
    expect(hotel.prices.get("i-tw")).toEqual({ unit: 0.3, rental: 0.35 });
    expect(hotel.prices.get("i-bt")).toEqual({ unit: 2.5 });
  });

  it("treats a blank cell as no change, and lists unknown codes rather than failing", () => {
    const result = plan("Code,Salon\nTW,\nXX9,1.00\n");
    expect(result.cellCount).toBe(0);
    expect(result.unknownCodes).toEqual(["XX9"]);
    expect(result.errors).toEqual([]);
  });

  it("refuses a bad number, a repeated code and a header with no card", () => {
    expect(plan("Code,Salon\nTW,abc\n").errors[0]).toContain("is not a price");
    expect(plan("Code,Salon\nTW,1\ntw,2\n").errors[0]).toContain("more than one row");
    expect(plan("Code\nTW\n").errors[0]).toContain("names no rate card");
    expect(plan("Code,Salon\nLOT,0\n").errors[0]).toContain("lot price");
  });

  it("reads quoted CSV, commas and doubled quotes included", () => {
    expect(parseCsv('a,"b, ""c""",d\r\n\n1,2,3')).toEqual([["a", 'b, "c"', "d"], ["1", "2", "3"]]);
  });
});

describe("deleting a rate card (0072)", () => {
  it("lets an unused card go and says why any other stays", () => {
    expect(rateCardDeleteBlock(0, null)).toBeNull();
    expect(rateCardDeleteBlock(1, null)).toMatch(/^1 customer is on this card\. Move them/);
    expect(rateCardDeleteBlock(4, "2026-12-08")).toMatch(/^4 customers are on this card/);
    expect(rateCardDeleteBlock(0, "2026-12-08")).toMatch(/price jobs for invoicing.*Deactivate it instead/);
  });

  it("is the pricing writers' action, names its laundry and reads the delete back", () => {
    const code = read("src/app/(app)/invoices/rate-cards/actions.ts");
    const body = code.slice(code.indexOf("export async function deleteRateCard"), code.indexOf("export async function duplicateRateCard"));
    expect(body).toMatch(/assertCapability\("pricing\.write"\)/);
    expect(body).toMatch(/\.delete\(\)\s+\.eq\("tenant_id", session\.tenantId\)\.eq\("id", id\)\s+\.select\("id"\)/);
    expect(body).toMatch(/data\.length === 0/);
  });
});

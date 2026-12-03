import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { itemPriceListFor, type LaundryPriceRow, type RateCardPriceRow } from "../laundry-billing";
import { buildItemPriceRows, buildRateCardPriceRows, effectiveListPrice, priceRowHint } from "../laundry-prices";
import { priceJob } from "../job-pricing";
import type { OrderItemInput } from "../laundry-orders";
import { RATE_CARD_NAME_MAX, rateCardDeleteConsequence, readRateCardForm } from "../rate-cards";
import { can, membershipRolesWith, ROLES } from "@/lib/roles";

const root = join(__dirname, "../../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const CUSTOMER = "cust-1";
const usual = (item_id: string, unit_price: number): LaundryPriceRow =>
  ({ customer_id: null, item_type: "towels", item_id, unit_price, bag_price: null, taxable: true });
const own = (item_id: string, unit_price: number): LaundryPriceRow =>
  ({ customer_id: CUSTOMER, item_type: "towels", item_id, unit_price, bag_price: null, taxable: true });
const card = (item_id: string, unit_price: number, bag_price: number | null = null): RateCardPriceRow =>
  ({ item_id, unit_price, bag_price, taxable: true });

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
    expect(priceRowHint(tw)).toBe("Usual price $0.22");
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
    expect(readRateCardForm("  Salon   rates ", "  ")).toEqual({ ok: true, value: { name: "Salon rates", notes: null } });
  });

  it("refuses a blank name and an over-long one, in the database's own limits", () => {
    expect(readRateCardForm("   ", null).ok).toBe(false);
    expect(readRateCardForm("x".repeat(RATE_CARD_NAME_MAX), null).ok).toBe(true);
    expect(readRateCardForm("x".repeat(RATE_CARD_NAME_MAX + 1), null).ok).toBe(false);
    expect(read("supabase/migrations/0068_rate_cards.sql"))
      .toMatch(new RegExp(`char_length\\(btrim\\(name\\)\\) between 1 and ${RATE_CARD_NAME_MAX}`));
  });

  it("says who goes back to the usual prices before a card is deleted", () => {
    expect(rateCardDeleteConsequence("Salon rates", 3, 12))
      .toBe("“Salon rates” is removed. Its 12 prices are deleted. 3 customers go back to your usual prices. "
        + "Jobs already approved keep the price they were approved at.");
    expect(rateCardDeleteConsequence("Empty", 0, 0)).toContain("No customer is on it.");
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

  it("puts the Billing tab behind pricing.read", () => {
    expect(read("src/lib/nav.ts"))
      .toMatch(/label: "Rate cards", href: "\/invoices\/rate-cards", capability: "pricing\.read"/);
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

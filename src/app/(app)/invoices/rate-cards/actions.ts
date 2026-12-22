"use server";

import { revalidatePath } from "next/cache";
import { assertCapability } from "@/lib/auth/context";
import { createClient } from "@/lib/supabase/server";
import { recordAudit } from "@/lib/audit";
import { describeDbError, done, fail, returnTo } from "@/lib/actions";
import { itemLabel } from "@/lib/domain/items";
import { readLotPrice } from "@/lib/domain/lot-booking";
import { readRateCardForm } from "@/lib/domain/rate-cards";
import { priceChanges } from "@/lib/domain/rate-card-audit";
import { MAX_IMPORT_BYTES, parseCsv, planRateCardImport } from "@/lib/domain/rate-card-import";
import { parsePriceForm, PRESENT_FIELD } from "../prices/price-form";

/**
 * Rate cards (0068): make one, edit it, price it, duplicate it, deactivate it, delete it.
 *
 * Gated on **`pricing.write`** — the Owner and the Office manager — which is
 * exactly the writer list 0068's policies name (`rate-cards.test.ts` pins the
 * two together). Assigning a card to a customer is on the customer's own page
 * (`updateCustomerBilling`, `billing.write`).
 *
 * Every read and write names the tenant (§23): a platform admin's session reads
 * every laundry, and a card id is posted straight back into a write. A write
 * that a policy refuses matches zero rows with no error, so each one reads its
 * rows back and treats none as a failure.
 */

const LIST = "/invoices/rate-cards";
const detail = (id: string) => `${LIST}/${id}`;

type Client = Awaited<ReturnType<typeof createClient>>;

function duplicateNameError(error: { code?: string }, name: string): string | null {
  return error.code === "23505" ? `There is already a rate card called “${name}”.` : null;
}

async function loadCard(supabase: Client, tenantId: string, id: string) {
  const { data } = await supabase
    .from("rate_cards").select("id, code, name, description, is_active, lot_price_ex_gst")
    .eq("tenant_id", tenantId).eq("id", id)
    .maybeSingle<{ id: string; code: string; name: string; description: string | null;
                   is_active: boolean; lot_price_ex_gst: number | string | null }>();
  return data;
}

/** The card's lot price: blank means "use the laundry's own lot price". */
function readCardLotPrice(raw: FormDataEntryValue | null): { ok: true; value: number | null } | { ok: false; error: string } {
  const text = String(raw ?? "").trim();
  if (text === "") return { ok: true, value: null };
  const read = readLotPrice(text);
  return read.ok ? { ok: true, value: read.price } : { ok: false, error: `Lot price: ${read.error}` };
}

export async function createRateCard(formData: FormData): Promise<void> {
  const session = await assertCapability("pricing.write");
  const read = readRateCardForm(formData.get("name"), formData.get("description"));
  if (!read.ok) return fail(LIST, read.error);

  const supabase = await createClient();
  // The code (RC00001…) is given by the database (0068's trigger).
  const { data, error } = await supabase
    .from("rate_cards")
    .insert({ tenant_id: session.tenantId, name: read.value.name, description: read.value.description,
              created_by: session.userId })
    .select("id, code")
    .single<{ id: string; code: string }>();
  if (error || !data) {
    return fail(LIST, (error && duplicateNameError(error, read.value.name)) ?? describeDbError(error!));
  }

  await recordAudit(session, {
    entity: "rate_card", entityId: data.id, action: "create",
    summary: `Rate card ${data.code} created: ${read.value.name}`,
  });
  revalidatePath(LIST);
  return done(detail(data.id),
    `Created ${data.code} “${read.value.name}”. Set the prices that differ from Standard, then assign it to customers on their page.`);
}

export async function updateRateCard(formData: FormData): Promise<void> {
  const session = await assertCapability("pricing.write");
  const id = String(formData.get("id") ?? "");
  const read = readRateCardForm(formData.get("name"), formData.get("description"));
  if (!read.ok) return fail(detail(id), read.error);
  const lot = readCardLotPrice(formData.get("lot_price_ex_gst"));
  if (!lot.ok) return fail(detail(id), lot.error);

  const supabase = await createClient();
  const before = await loadCard(supabase, session.tenantId, id);
  if (!before) return fail(LIST, "That rate card could not be found.");

  const { data, error } = await supabase
    .from("rate_cards")
    .update({ name: read.value.name, description: read.value.description, lot_price_ex_gst: lot.value })
    .eq("tenant_id", session.tenantId).eq("id", id)
    .select("id");
  if (error) return fail(detail(id), duplicateNameError(error, read.value.name) ?? describeDbError(error));
  if (!data || data.length === 0) return fail(detail(id), "That rate card could not be saved.");

  const beforeLot = before.lot_price_ex_gst === null ? null : Number(before.lot_price_ex_gst);
  await recordAudit(session, {
    entity: "rate_card", entityId: id, action: "update",
    summary: `Rate card ${before.code} details: ${read.value.name}`,
    metadata: {
      name: { from: before.name, to: read.value.name },
      lotPriceExGst: { from: beforeLot, to: lot.value },
    },
  });
  revalidatePath(LIST);
  revalidatePath(detail(id));
  return done(detail(id), "Rate card details saved.");
}

/** Activate or deactivate (decision 3). The way out for a card too used to delete. */
export async function setRateCardActive(formData: FormData): Promise<void> {
  const session = await assertCapability("pricing.write");
  const id = String(formData.get("id") ?? "");
  const active = formData.get("active") === "true";
  const supabase = await createClient();
  const card = await loadCard(supabase, session.tenantId, id);
  if (!card) return fail(LIST, "That rate card could not be found.");

  const { data, error } = await supabase
    .from("rate_cards").update({ is_active: active })
    .eq("tenant_id", session.tenantId).eq("id", id)
    .select("id");
  if (error) return fail(detail(id), describeDbError(error));
  if (!data || data.length === 0) return fail(detail(id), "That rate card could not be changed.");

  await recordAudit(session, {
    entity: "rate_card", entityId: id, action: "update",
    summary: `Rate card ${card.code} ${active ? "activated" : "deactivated"}: ${card.name}`,
    metadata: { isActive: { from: card.is_active, to: active } },
  });
  revalidatePath(LIST);
  revalidatePath(detail(id));
  return done(detail(id), active
    ? `“${card.name}” is active again and can be assigned to customers.`
    : `“${card.name}” is inactive. Customers already on it keep its prices until you move them.`);
}

/**
 * Delete a card nobody has used, for good (0072). Whether it is unused is
 * `guard_rate_card_delete`'s to decide: it sees customers this session cannot
 * (archived ones), and its refusal is a sentence. The audit row keeps the card's
 * prices, so one deleted by mistake can be typed back in.
 */
export async function deleteRateCard(formData: FormData): Promise<void> {
  const session = await assertCapability("pricing.write");
  const id = String(formData.get("id") ?? "");
  const back = returnTo(formData, LIST);
  const supabase = await createClient();
  const card = await loadCard(supabase, session.tenantId, id);
  if (!card) return fail(back, "That rate card could not be found. It may already have been deleted.");

  const { data: prices } = await supabase
    .from("rate_card_prices").select("item_id, unit_price, bag_price, rental_price, taxable")
    .eq("tenant_id", session.tenantId).eq("rate_card_id", id);

  const { data, error } = await supabase
    .from("rate_cards").delete()
    .eq("tenant_id", session.tenantId).eq("id", id)
    .select("id");
  if (error) return fail(back, describeDbError(error));
  if (!data || data.length === 0) return fail(back, "That rate card could not be deleted.");

  await recordAudit(session, {
    entity: "rate_card", entityId: id, action: "delete",
    summary: `Rate card ${card.code} deleted: ${card.name}`,
    metadata: { card, prices: prices ?? [] },
  });
  revalidatePath(LIST);
  return done(back, `Deleted rate card “${card.name}”.`);
}

/**
 * Duplicate a card (requirement 2.8): every price, rental price and the lot
 * price, under a new name. Customers are never copied — the copy exists to be
 * changed and then assigned to somebody else.
 */
export async function duplicateRateCard(formData: FormData): Promise<void> {
  const session = await assertCapability("pricing.write");
  const sourceId = String(formData.get("id") ?? "");
  const read = readRateCardForm(formData.get("name"), formData.get("description"));
  if (!read.ok) return fail(detail(sourceId), read.error);

  const supabase = await createClient();
  const source = await loadCard(supabase, session.tenantId, sourceId);
  if (!source) return fail(LIST, "That rate card could not be found.");

  const { data: prices, error: priceError } = await supabase
    .from("rate_card_prices").select("item_id, unit_price, bag_price, rental_price, taxable")
    .eq("tenant_id", session.tenantId).eq("rate_card_id", sourceId)
    .returns<Array<{ item_id: string; unit_price: number; bag_price: number | null;
                     rental_price: number | null; taxable: boolean }>>();
  if (priceError) return fail(detail(sourceId), describeDbError(priceError));

  const { data: copy, error } = await supabase
    .from("rate_cards")
    .insert({ tenant_id: session.tenantId, name: read.value.name,
              description: read.value.description ?? source.description,
              lot_price_ex_gst: source.lot_price_ex_gst, created_by: session.userId })
    .select("id, code")
    .single<{ id: string; code: string }>();
  if (error || !copy) {
    return fail(detail(sourceId), (error && duplicateNameError(error, read.value.name)) ?? describeDbError(error!));
  }

  if ((prices ?? []).length > 0) {
    const { error: copyError } = await supabase.from("rate_card_prices").insert(
      (prices ?? []).map((price) => ({ ...price, tenant_id: session.tenantId, rate_card_id: copy.id,
                                       created_by: session.userId })),
    );
    if (copyError) {
      // Half a copy is worse than none: the new card would look complete and
      // charge Standard for everything that did not arrive.
      await supabase.from("rate_cards").delete().eq("tenant_id", session.tenantId).eq("id", copy.id);
      return fail(detail(sourceId), `The copy could not be made: ${describeDbError(copyError)}`);
    }
  }

  await recordAudit(session, {
    entity: "rate_card", entityId: copy.id, action: "create",
    summary: `Rate card ${copy.code} created as a copy of ${source.code}: ${read.value.name}`,
    metadata: { copiedFrom: source.id, prices: (prices ?? []).length },
  });
  revalidatePath(LIST);
  return done(detail(copy.id),
    `Copied ${source.code} to ${copy.code} “${read.value.name}” with ${(prices ?? []).length} prices. Change the ones that differ, then assign it.`);
}

/**
 * Save a card's prices. The same form, the same parser and the same
 * read → update / insert / delete diff as `saveLaundryPrices`, scoped to one
 * card and to the item codes the form was showing (`present`), so saving from a
 * search never clears what the search hid.
 *
 * The audit row carries **every changed code, previous and new** (requirement
 * 2.12), not just a count.
 */
export async function saveRateCardPrices(formData: FormData): Promise<void> {
  const session = await assertCapability("pricing.write");
  const cardId = String(formData.get("rate_card_id") ?? "").trim();
  const path = detail(cardId);

  const present = [...new Set(
    formData.getAll(PRESENT_FIELD).map((raw) => String(raw).trim()).filter(Boolean),
  )];
  if (present.length === 0) return fail(path, "That form posted no prices to save.");

  const supabase = await createClient();
  const card = await loadCard(supabase, session.tenantId, cardId);
  if (!card) return fail(LIST, "That rate card could not be found.");

  const { data: items, error: itemError } = await supabase
    .from("items").select("id, item_code, name")
    .eq("tenant_id", session.tenantId)
    .is("deleted_at", null)
    .in("id", present)
    .returns<Array<{ id: string; item_code: string | null; name: string }>>();
  if (itemError) return fail(path, describeDbError(itemError));
  const byId = new Map((items ?? []).map((item) => [item.id, item]));
  const unknown = present.filter((id) => !byId.has(id));
  if (unknown.length > 0) {
    return fail(path, `${unknown.length} of those items are no longer in your item list. `
      + "Reload the page and try again.");
  }

  const labels = new Map([...byId].map(([id, item]) => [id, itemLabel(item)]));
  const parsed = parsePriceForm(formData, labels);
  if (!parsed.ok) return fail(path, parsed.error);

  const { data: existing, error: readError } = await supabase
    .from("rate_card_prices").select("id, item_id, unit_price, bag_price, rental_price, taxable")
    .eq("tenant_id", session.tenantId)
    .eq("rate_card_id", cardId)
    .in("item_id", present)
    .returns<Array<{ id: string; item_id: string; unit_price: number | string; bag_price: number | string | null;
                     rental_price: number | string | null; taxable: boolean }>>();
  if (readError) return fail(path, describeDbError(readError));
  const rowByItem = new Map((existing ?? []).map((row) => [row.item_id, row]));

  const changes = priceChanges(existing ?? [], parsed.entries, parsed.cleared, labels);
  if (changes.length === 0) return done(path, "Nothing changed — the prices on this card are as they were.");

  const inserts = [];
  for (const entry of parsed.entries) {
    const row = { unit_price: entry.unitPrice, bag_price: entry.bagPrice,
                  rental_price: entry.rentalPrice, taxable: entry.taxable };
    const current = rowByItem.get(entry.itemId);
    if (current) {
      const { error } = await supabase.from("rate_card_prices").update(row)
        .eq("tenant_id", session.tenantId).eq("id", current.id);
      if (error) return fail(path, describeDbError(error));
    } else {
      inserts.push({ ...row, tenant_id: session.tenantId, rate_card_id: cardId,
                     item_id: entry.itemId, created_by: session.userId });
    }
  }
  if (inserts.length > 0) {
    const { error } = await supabase.from("rate_card_prices").insert(inserts);
    if (error) return fail(path, describeDbError(error));
  }

  // A blank field means "this card charges the Standard price for that code".
  const removals = parsed.cleared
    .map((itemId) => rowByItem.get(itemId)?.id)
    .filter((id): id is string => Boolean(id));
  if (removals.length > 0) {
    const { error } = await supabase.from("rate_card_prices").delete()
      .eq("tenant_id", session.tenantId).in("id", removals);
    if (error) return fail(path, describeDbError(error));
  }

  // `updated_at` on the card is its "last modified" (requirement 2.1): a price
  // change is a change to the card.
  await supabase.from("rate_cards").update({ updated_at: new Date().toISOString() })
    .eq("tenant_id", session.tenantId).eq("id", cardId);

  await recordAudit(session, {
    entity: "rate_card", entityId: cardId, action: "update",
    summary: `Rate card ${card.code} prices (${card.name}): ${changes.length} code${changes.length === 1 ? "" : "s"} changed`,
    metadata: { changes },
  });
  revalidatePath(path);
  revalidatePath(LIST);
  return done(path,
    `Saved ${changes.length} change${changes.length === 1 ? "" : "s"} to “${card.name}”. Jobs priced from now on for its customers use these rates.`);
}

/**
 * Import rate cards from a spreadsheet (requirement 2.11). The browser shows a
 * dry run; this re-plans from the **raw text** against today's items and cards,
 * so nothing the preview said is trusted. Refused whole if the plan has an
 * error — half an import is a price list nobody can account for.
 *
 * Writes in batches (one read of the cards' existing prices, one upsert per
 * thousand rows on `uq_rate_card_prices_item`), so a sheet of 400 cards is a
 * handful of requests, not 56,000. A blank cell changes nothing, so a row the
 * sheet only half fills keeps its other fields — hence the read and merge.
 */
export async function importRateCards(formData: FormData): Promise<void> {
  const session = await assertCapability("pricing.write");
  const back = `${LIST}/import`;
  const text = String(formData.get("csv") ?? "");
  if (!text.trim()) return fail(back, "Choose a CSV file first.");
  if (text.length > MAX_IMPORT_BYTES) return fail(back, "That file is too large for one import. Split it.");

  const supabase = await createClient();
  const [{ data: items }, { data: cards }] = await Promise.all([
    supabase.from("items").select("id, item_code").eq("tenant_id", session.tenantId)
      .is("deleted_at", null).returns<Array<{ id: string; item_code: string | null }>>(),
    supabase.from("rate_cards").select("id, name").eq("tenant_id", session.tenantId)
      .returns<Array<{ id: string; name: string }>>(),
  ]);
  const plan = planRateCardImport(parseCsv(text), { items: items ?? [], cards: cards ?? [] });
  if (plan.errors.length > 0) {
    return fail(back, `Nothing was imported: ${plan.errors[0]}${plan.errors.length > 1 ? ` (and ${plan.errors.length - 1} more)` : ""}`);
  }
  if (plan.cellCount === 0) return fail(back, "That file has no prices in it.");

  // 1. Cards to create, with their lot price.
  const created: string[] = [];
  const idByName = new Map<string, string>();
  for (const card of plan.cards) {
    if (card.existingId) { idByName.set(card.name, card.existingId); continue; }
    const { data, error } = await supabase.from("rate_cards")
      .insert({ tenant_id: session.tenantId, name: card.name, created_by: session.userId,
                lot_price_ex_gst: card.lotPriceExGst ?? null,
                description: "Imported from a spreadsheet." })
      .select("id, code").single<{ id: string; code: string }>();
    if (error || !data) return fail(back, `Stopped at “${card.name}”: ${describeDbError(error!)}`);
    idByName.set(card.name, data.id);
    created.push(data.code);
  }

  // 2. Lot prices on existing cards.
  for (const card of plan.cards) {
    if (!card.existingId || card.lotPriceExGst === undefined) continue;
    const { error } = await supabase.from("rate_cards").update({ lot_price_ex_gst: card.lotPriceExGst })
      .eq("tenant_id", session.tenantId).eq("id", card.existingId);
    if (error) return fail(back, `Stopped at “${card.name}”: ${describeDbError(error)}`);
  }

  // 3. Prices: merge with what is there, then upsert in batches.
  const cardIds = [...idByName.values()];
  const existing = new Map<string, { unit_price: number; bag_price: number | null; rental_price: number | null; taxable: boolean }>();
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.from("rate_card_prices")
      .select("rate_card_id, item_id, unit_price, bag_price, rental_price, taxable")
      .eq("tenant_id", session.tenantId).in("rate_card_id", cardIds)
      .order("id").range(offset, offset + 999)
      .returns<Array<{ rate_card_id: string; item_id: string; unit_price: number; bag_price: number | null;
                       rental_price: number | null; taxable: boolean }>>();
    if (error) return fail(back, describeDbError(error));
    for (const row of data ?? []) existing.set(`${row.rate_card_id}:${row.item_id}`, row);
    if (!data || data.length < 1000) break;
  }
  const rows = [];
  for (const card of plan.cards) {
    const cardId = idByName.get(card.name)!;
    for (const [itemId, posted] of card.prices) {
      const was = existing.get(`${cardId}:${itemId}`);
      rows.push({
        tenant_id: session.tenantId, rate_card_id: cardId, item_id: itemId,
        unit_price: posted.unit ?? was?.unit_price ?? 0,
        bag_price: was?.bag_price ?? null,
        rental_price: posted.rental ?? was?.rental_price ?? null,
        taxable: was?.taxable ?? true,
        created_by: session.userId,
      });
    }
  }
  for (let i = 0; i < rows.length; i += 1000) {
    const { error } = await supabase.from("rate_card_prices")
      .upsert(rows.slice(i, i + 1000), { onConflict: "rate_card_id,item_id" });
    if (error) return fail(back, `Stopped part-way (cards already created stay): ${describeDbError(error)}`);
  }

  await recordAudit(session, {
    entity: "rate_card", entityId: null, action: "sync",
    summary: `Rate cards imported: ${plan.cards.length} cards (${created.length} new), ${plan.cellCount} prices`,
    metadata: { created, cards: plan.cards.map((card) => card.name), prices: plan.cellCount,
                skippedCodes: plan.unknownCodes },
  });
  revalidatePath(LIST);
  return done(LIST,
    `Imported ${plan.cellCount} prices across ${plan.cards.length} rate cards (${created.length} new).`
    + (plan.unknownCodes.length > 0 ? ` ${plan.unknownCodes.length} unknown item codes were skipped.` : ""));
}

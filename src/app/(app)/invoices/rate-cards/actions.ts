"use server";

import { revalidatePath } from "next/cache";
import { assertCapability } from "@/lib/auth/context";
import { createClient } from "@/lib/supabase/server";
import { recordAudit } from "@/lib/audit";
import { describeDbError, done, fail } from "@/lib/actions";
import { itemLabel } from "@/lib/domain/items";
import { readRateCardForm } from "@/lib/domain/rate-cards";
import { parsePriceForm, PRESENT_FIELD } from "../prices/price-form";

/**
 * Rate cards (0068): make one, rename it, price it, delete it.
 *
 * Gated on **`pricing.write`** — the Owner and the Office manager — which is
 * exactly the writer list 0068's policies name (`rate-cards.test.ts` pins the
 * two together). Assigning a card to a customer is not here: it is a billing
 * setting on the customer's own card (`updateCustomerBilling`, `billing.write`).
 *
 * Every read and write names the tenant (§23). A platform admin's session reads
 * every laundry, and a card id is posted straight back into a write.
 */

const LIST = "/invoices/rate-cards";
const detail = (id: string) => `${LIST}/${id}`;

function duplicateName(error: { code?: string }, name: string): string | null {
  return error.code === "23505" ? `There is already a rate card called “${name}”.` : null;
}

export async function createRateCard(formData: FormData): Promise<void> {
  const session = await assertCapability("pricing.write");
  const read = readRateCardForm(formData.get("name"), formData.get("notes"));
  if (!read.ok) return fail(LIST, read.error);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("rate_cards")
    .insert({ tenant_id: session.tenantId, name: read.value.name, notes: read.value.notes,
              created_by: session.userId })
    .select("id")
    .single<{ id: string }>();
  if (error || !data) {
    return fail(LIST, (error && duplicateName(error, read.value.name)) ?? describeDbError(error!));
  }

  await recordAudit(session, {
    entity: "rate_card", entityId: data.id, action: "create",
    summary: `Rate card created: ${read.value.name}`,
  });
  revalidatePath(LIST);
  // Straight to its prices: a card with no prices charges the usual list, so
  // pricing it is the next thing anybody making one does.
  return done(detail(data.id),
    `Created “${read.value.name}”. Set its prices below, then put customers on it from their Billing & pricing card.`);
}

export async function updateRateCard(formData: FormData): Promise<void> {
  const session = await assertCapability("pricing.write");
  const id = String(formData.get("id") ?? "");
  const read = readRateCardForm(formData.get("name"), formData.get("notes"));
  if (!read.ok) return fail(detail(id), read.error);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("rate_cards")
    .update({ name: read.value.name, notes: read.value.notes })
    .eq("tenant_id", session.tenantId)
    .eq("id", id)
    .select("id");
  if (error) return fail(detail(id), duplicateName(error, read.value.name) ?? describeDbError(error));
  // A policy refusing a caller writes zero rows with no error, so the row count
  // is the only proof the rename landed.
  if (!data || data.length === 0) return fail(LIST, "That rate card could not be found.");

  await recordAudit(session, {
    entity: "rate_card", entityId: id, action: "update", summary: `Rate card renamed: ${read.value.name}`,
  });
  revalidatePath(LIST);
  return done(detail(id), "Rate card details saved.");
}

export async function deleteRateCard(formData: FormData): Promise<void> {
  const session = await assertCapability("pricing.write");
  const id = String(formData.get("id") ?? "");
  const supabase = await createClient();

  const { data: card } = await supabase
    .from("rate_cards").select("id, name")
    .eq("tenant_id", session.tenantId).eq("id", id)
    .maybeSingle<{ id: string; name: string }>();
  if (!card) return fail(LIST, "That rate card could not be found.");

  // The customers on it are unassigned by the database (`on delete set null`)
  // and its prices go with it (`on delete cascade`); counted first so the audit
  // row and the toast can say how many.
  const { count } = await supabase
    .from("customers").select("id", { count: "exact", head: true })
    .eq("tenant_id", session.tenantId).eq("rate_card_id", id);

  const { data: gone, error } = await supabase
    .from("rate_cards").delete()
    .eq("tenant_id", session.tenantId).eq("id", id)
    .select("id");
  if (error) return fail(detail(id), describeDbError(error));
  if (!gone || gone.length === 0) return fail(detail(id), "That rate card could not be deleted.");

  await recordAudit(session, {
    entity: "rate_card", entityId: id, action: "delete",
    summary: `Rate card deleted: ${card.name}`, metadata: { customersUnassigned: count ?? 0 },
  });
  revalidatePath(LIST);
  const n = count ?? 0;
  return done(LIST, n === 0
    ? `Deleted “${card.name}”.`
    : `Deleted “${card.name}”. ${n === 1 ? "Its customer is" : `Its ${n} customers are`} back on your usual prices.`);
}

/**
 * Save a rate card's prices. The same form, the same parser and the same
 * read → update / insert / delete diff as `saveLaundryPrices`, scoped to one
 * card and to the item codes the form was showing (`present`), so saving from a
 * search never clears what the search hid.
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
  const { data: card } = await supabase
    .from("rate_cards").select("id, name")
    .eq("tenant_id", session.tenantId).eq("id", cardId)
    .maybeSingle<{ id: string; name: string }>();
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

  const parsed = parsePriceForm(formData, new Map([...byId].map(([id, item]) => [id, itemLabel(item)])));
  if (!parsed.ok) return fail(path, parsed.error);

  const { data: existing, error: readError } = await supabase
    .from("rate_card_prices").select("id, item_id")
    .eq("tenant_id", session.tenantId)
    .eq("rate_card_id", cardId)
    .in("item_id", present)
    .returns<Array<{ id: string; item_id: string }>>();
  if (readError) return fail(path, describeDbError(readError));
  const idByItem = new Map((existing ?? []).map((row) => [row.item_id, row.id]));

  const inserts = [];
  for (const entry of parsed.entries) {
    const row = { unit_price: entry.unitPrice, bag_price: entry.bagPrice, taxable: entry.taxable };
    const id = idByItem.get(entry.itemId);
    if (id) {
      const { error } = await supabase.from("rate_card_prices").update(row)
        .eq("tenant_id", session.tenantId).eq("id", id);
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

  // A blank field means "this card charges the usual price for that code".
  const removals = parsed.cleared
    .map((itemId) => idByItem.get(itemId))
    .filter((id): id is string => Boolean(id));
  if (removals.length > 0) {
    const { error } = await supabase.from("rate_card_prices").delete()
      .eq("tenant_id", session.tenantId).in("id", removals);
    if (error) return fail(path, describeDbError(error));
  }

  await recordAudit(session, {
    entity: "rate_card", entityId: cardId, action: "update",
    summary: `Rate card prices (${card.name}): ${parsed.entries.length} priced, ${removals.length} cleared`,
    metadata: { priced: parsed.entries.length, cleared: removals.length },
  });
  revalidatePath(path);
  return done(path,
    `Saved “${card.name}”. New jobs for every customer on it are priced from these rates.`);
}

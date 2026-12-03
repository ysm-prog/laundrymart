import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/auth/context";
import { createClient } from "@/lib/supabase/server";
import { can } from "@/lib/roles";
import { Card, Notice, PageContainer, PageHeader } from "@/components/ui";
import { Field, Input, SubmitButton, Textarea } from "@/components/form";
import { ConfirmSubmit } from "@/components/confirm-submit";
import type { LaundryPriceRow, RateCardPriceRow } from "@/lib/domain/laundry-billing";
import { buildRateCardPriceRows } from "@/lib/domain/laundry-prices";
import { rateCardDeleteConsequence } from "@/lib/domain/rate-cards";
import { ItemPriceTable } from "../../prices/item-price-table";
import { PRICE_LIST_ITEM_COLUMNS, type PriceListItem } from "../../prices/items";
import { deleteRateCard, updateRateCard } from "../actions";

export const metadata = { title: "Rate card" };
export const dynamic = "force-dynamic";

/**
 * One rate card: its name, its price for each item code, and who is on it.
 *
 * The price table is the same component as the usual list and a customer's own
 * list. A blank field shows the usual price beneath it, because that is what a
 * customer on this card is charged for a code the card leaves blank.
 */
export default async function RateCardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireCapability("pricing.read");
  const writable = can(session.role, "pricing.write");
  const supabase = await createClient();

  // §23: named by tenant, so a card from another laundry is a 404 here rather
  // than a price list saved into the wrong business.
  const { data: card } = await supabase
    .from("rate_cards").select("id, name, notes")
    .eq("tenant_id", session.tenantId).eq("id", id)
    .maybeSingle<{ id: string; name: string; notes: string | null }>();
  if (!card) notFound();

  const [{ data: items }, { data: cardRows }, { data: usual }, { data: customers }] = await Promise.all([
    supabase.from("items").select(PRICE_LIST_ITEM_COLUMNS)
      .eq("tenant_id", session.tenantId).is("deleted_at", null)
      .eq("status", "active").eq("is_sell", true)
      .order("item_code", { nullsFirst: false })
      .returns<PriceListItem[]>(),
    supabase.from("rate_card_prices").select("item_id, unit_price, bag_price, taxable")
      .eq("tenant_id", session.tenantId).eq("rate_card_id", id)
      .returns<RateCardPriceRow[]>(),
    supabase.from("laundry_prices")
      .select("customer_id, item_type, item_id, unit_price, bag_price, taxable")
      .eq("tenant_id", session.tenantId).is("customer_id", null)
      .returns<LaundryPriceRow[]>(),
    supabase.from("customers").select("id, customer_number, business_name")
      .eq("tenant_id", session.tenantId).eq("rate_card_id", id).is("deleted_at", null)
      .order("business_name")
      .returns<Array<{ id: string; customer_number: string; business_name: string }>>(),
  ]);

  const rows = buildRateCardPriceRows(items ?? [], cardRows ?? [], usual ?? []);
  const onCard = customers ?? [];

  return (
    <PageContainer width="form">
      <div className="space-y-6">
        <PageHeader
          title={card.name}
          description={card.notes ?? "A rate card: the price of each item code for the customers on it."}
          back={{ href: "/invoices/rate-cards", label: "All rate cards" }}
        />

        <Notice tone="warning" title="Where a change lands">
          A new price is used by every job you price or approve for these customers from now on. A
          job you have <strong>already approved</strong> keeps the price it was approved at.
        </Notice>

        <ItemPriceTable
          title="Prices on this card"
          description="Blank means the usual price, shown under each item code. GST included."
          rows={rows}
          rateCardId={card.id}
          writable={writable}
          submitLabel="Save card prices"
        />

        <Card
          title="Customers on this card"
          description="Put a customer on a card, or take them off, from the Billing & pricing card on their page."
        >
          {onCard.length === 0 ? (
            <p className="text-sm text-muted-foreground">No customer is on this card yet.</p>
          ) : (
            <ul className="divide-y">
              {onCard.map((customer) => (
                <li key={customer.id}>
                  <Link href={`/customers/${customer.id}`}
                        className="flex min-h-11 items-center justify-between gap-3 text-sm hover:underline">
                    <span className="font-medium">{customer.business_name}</span>
                    <span className="text-muted-foreground">{customer.customer_number}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        {writable ? (
          <>
            <Card title="Card details">
              <form action={updateRateCard} className="grid gap-4">
                <input type="hidden" name="id" value={card.id} />
                <Field label="Name" name="name" required>
                  <Input name="name" required defaultValue={card.name} />
                </Field>
                <Field label="Notes" name="notes">
                  <Textarea name="notes" rows={2} defaultValue={card.notes} />
                </Field>
                <div>
                  <SubmitButton size="md" variant="secondary">Save details</SubmitButton>
                </div>
              </form>
            </Card>

            <Card title="Delete this card">
              <form action={deleteRateCard} className="contents">
                <input type="hidden" name="id" value={card.id} />
                <ConfirmSubmit
                  label="Delete rate card"
                  eyebrow="Customers go back to your usual prices"
                  consequence={rateCardDeleteConsequence(card.name, onCard.length, cardRows?.length ?? 0)}
                  pendingLabel="Deleting…"
                  cancelLabel="Keep it"
                />
              </form>
            </Card>
          </>
        ) : null}
      </div>
    </PageContainer>
  );
}

import Link from "next/link";
import { notFound } from "next/navigation";
import { requireCapability } from "@/lib/auth/context";
import { createClient } from "@/lib/supabase/server";
import { can } from "@/lib/roles";
import { counted, dateTime, money } from "@/lib/format";
import { Badge, Card, Notice, PageContainer, PageHeader } from "@/components/ui";
import { Field, Input, SubmitButton, Textarea } from "@/components/form";
import { ConfirmSubmit } from "@/components/confirm-submit";
import type { LaundryPriceRow, RateCardPriceRow } from "@/lib/domain/laundry-billing";
import { buildRateCardPriceRows } from "@/lib/domain/laundry-prices";
import { duplicateName, rateCardDeactivateConsequence, rateCardDeleteBlock, sharedCardWarning } from "@/lib/domain/rate-cards";
import { loadStandardLotPrice } from "@/lib/orders/lot-price";
import { ItemPriceTable } from "../../prices/item-price-table";
import { PRICE_LIST_ITEM_COLUMNS, type PriceListItem } from "../../prices/items";
import { deleteRateCard, duplicateRateCard, setRateCardActive, updateRateCard } from "../actions";
import { DeleteRateCardButton } from "../delete-button";

export const metadata = { title: "Rate card" };
export const dynamic = "force-dynamic";

type CardRow = {
  id: string; code: string; name: string; description: string | null; is_active: boolean;
  lot_price_ex_gst: number | string | null; created_at: string; updated_at: string;
  first_used_at: string | null;
};

/**
 * One rate card: its prices by item code (every item in the master list,
 * requirement 2.2), its lot price, who is on it, and its history in brief.
 *
 * A blank code charges the Standard price, shown under it (decision 7), and the
 * "No price yet" chip lists those codes, so a card's gaps are visible rather than
 * discovered on an invoice (2.10).
 */
export default async function RateCardPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const session = await requireCapability("pricing.read");
  const writable = can(session.role, "pricing.write");
  const supabase = await createClient();

  // §23: named by tenant, so a card from another laundry is a 404 here.
  const { data: card } = await supabase
    .from("rate_cards")
    .select("id, code, name, description, is_active, lot_price_ex_gst, created_at, updated_at, first_used_at")
    .eq("tenant_id", session.tenantId).eq("id", id)
    .maybeSingle<CardRow>();
  if (!card) notFound();

  const [{ data: items }, { data: cardRows }, { data: usual }, { data: customers }, { data: names }, standardLot] =
    await Promise.all([
      supabase.from("items").select(PRICE_LIST_ITEM_COLUMNS)
        .eq("tenant_id", session.tenantId).is("deleted_at", null)
        .eq("status", "active").eq("is_sell", true)
        .order("item_code", { nullsFirst: false })
        .returns<PriceListItem[]>(),
      supabase.from("rate_card_prices").select("item_id, unit_price, bag_price, rental_price, taxable")
        .eq("tenant_id", session.tenantId).eq("rate_card_id", id)
        .returns<RateCardPriceRow[]>(),
      supabase.from("laundry_prices")
        .select("customer_id, item_type, item_id, unit_price, bag_price, taxable")
        .eq("tenant_id", session.tenantId).is("customer_id", null)
        .returns<LaundryPriceRow[]>(),
      supabase.from("customers").select("id, customer_number, business_name, status")
        .eq("tenant_id", session.tenantId).eq("rate_card_id", id).is("deleted_at", null)
        .order("business_name")
        .returns<Array<{ id: string; customer_number: string; business_name: string; status: string }>>(),
      supabase.from("rate_cards").select("name").eq("tenant_id", session.tenantId)
        .returns<Array<{ name: string }>>(),
      loadStandardLotPrice(supabase, session.tenantId),
    ]);

  const rows = buildRateCardPriceRows(items ?? [], cardRows ?? [], usual ?? []);
  const onCard = customers ?? [];
  const lot = card.lot_price_ex_gst === null ? null : Number(card.lot_price_ex_gst);
  const suggestedCopy = duplicateName(card.name, (names ?? []).map((row) => row.name));

  return (
    <PageContainer width="form">
      <div className="space-y-6">
        <PageHeader
          title={card.name}
          description={`${card.code}${card.description ? ` · ${card.description}` : ""}`}
          back={{ href: "/invoices/rate-cards", label: "All rate cards" }}
          actions={card.is_active ? <Badge tone="success">Active</Badge> : <Badge tone="neutral">Inactive</Badge>}
        />

        {!card.is_active ? (
          <Notice tone="warning" title="This card is inactive">
            It cannot be assigned to anybody new. {onCard.length > 0
              ? `The ${counted(onCard.length, "customer")} already on it keep these prices until you move them to another card.`
              : "Nobody is on it."}
          </Notice>
        ) : null}

        <Notice tone="info" title="Where a change lands">
          A new price applies to every job priced for this card&rsquo;s customers from then on. A job
          already priced keeps its price, so invoices already raised never change. Leave a code blank
          to charge the Standard price, shown under it.
        </Notice>

        <ItemPriceTable
          title="Prices on this card"
          description="Per piece, optionally per bag for bulk lots, and optionally a different price for rental laundry. GST included."
          rows={rows}
          rateCardId={card.id}
          writable={writable}
          confirmMessage={sharedCardWarning(onCard.length)}
          submitLabel="Save card prices"
        />

        <Card title={`Customers on this card (${onCard.length})`}
              description="Assign a card, or change it, under Assigned rate card on the customer's page.">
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

        <Card title="Card details">
          {writable ? (
            <form action={updateRateCard} className="grid gap-4">
              <input type="hidden" name="id" value={card.id} />
              <Field label="Name" name="name" required>
                <Input name="name" required defaultValue={card.name} />
              </Field>
              <Field label="Description" name="description">
                <Textarea name="description" rows={2} defaultValue={card.description} />
              </Field>
              <Field label="Laundry by Lot — price per lot, excluding GST" name="lot_price_ex_gst"
                     hint={`Blank charges your standard lot price, ${money(standardLot.unitPriceExGst)}. A lot booking keeps the price of the day it was booked.`}>
                <Input name="lot_price_ex_gst" type="number" step="0.01" min={0} inputMode="decimal"
                       defaultValue={lot} placeholder={money(standardLot.unitPriceExGst)} />
              </Field>
              <div>
                <SubmitButton size="md" variant="secondary">Save details</SubmitButton>
              </div>
            </form>
          ) : (
            <dl className="grid gap-2 text-sm">
              <div className="flex justify-between gap-4"><dt className="text-muted-foreground">Lot price</dt>
                <dd>{lot === null ? `Standard (${money(standardLot.unitPriceExGst)})` : `${money(lot)} excl. GST`}</dd></div>
            </dl>
          )}
          <p className="mt-4 text-xs text-muted-foreground">
            Created {dateTime(card.created_at)} · last changed {dateTime(card.updated_at)}.
          </p>
        </Card>

        {writable ? (
          <>
            <Card title="Duplicate this card"
                  description="Copies every price, rental price and the lot price under a new name. No customers are copied.">
              <form action={duplicateRateCard} className="grid gap-4">
                <input type="hidden" name="id" value={card.id} />
                <Field label="Name for the copy" name="name" required>
                  <Input name="name" id="copy-name" required defaultValue={suggestedCopy} />
                </Field>
                <div>
                  <SubmitButton size="md" variant="secondary" pendingLabel="Copying…">Duplicate</SubmitButton>
                </div>
              </form>
            </Card>

            <Card title={card.is_active ? "Deactivate this card" : "Activate this card"}>
              <form action={setRateCardActive} className="contents">
                <input type="hidden" name="id" value={card.id} />
                <input type="hidden" name="active" value={card.is_active ? "false" : "true"} />
                {card.is_active ? (
                  <ConfirmSubmit
                    label="Deactivate rate card"
                    eyebrow="Nobody new can be put on it"
                    consequence={rateCardDeactivateConsequence(card.name, onCard.length)}
                    pendingLabel="Deactivating…"
                    cancelLabel="Keep it active"
                  />
                ) : (
                  <SubmitButton size="md" variant="secondary" pendingLabel="Activating…">
                    Activate rate card
                  </SubmitButton>
                )}
              </form>
            </Card>

            <Card title="Delete this card"
                  description="For a card made by mistake. One that customers are on, or that has priced a job, can only be deactivated.">
              <DeleteRateCardButton label id={card.id} name={card.name} action={deleteRateCard}
                                    blocked={rateCardDeleteBlock(onCard.length, card.first_used_at)} />
            </Card>
          </>
        ) : null}
      </div>
    </PageContainer>
  );
}

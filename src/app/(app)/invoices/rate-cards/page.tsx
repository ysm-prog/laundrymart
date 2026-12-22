import Link from "next/link";
import { requireCapability } from "@/lib/auth/context";
import { createClient } from "@/lib/supabase/server";
import { can } from "@/lib/roles";
import { counted, date as formatDate } from "@/lib/format";
import { Badge, ButtonLink, Card, DataTable, EmptyState, Notice, PageContainer, PageHeader } from "@/components/ui";
import { Field, Input, SubmitButton, Textarea } from "@/components/form";
import { ListControls, Pagination, pageFrom, rangeFor } from "@/components/list-controls";
import { FilterChips, FilterSummary } from "@/components/filters";
import { filterHref, isFiltered } from "@/lib/filters";
import { RATE_CARD_NAME_MAX, RATE_CARD_STATUSES, orSearchTerm, rateCardDeleteBlock } from "@/lib/domain/rate-cards";
import { createRateCard, deleteRateCard } from "./actions";
import { DeleteRateCardButton } from "./delete-button";

export const metadata = { title: "Rate cards" };
export const dynamic = "force-dynamic";

type CardRow = {
  id: string; code: string; name: string; description: string | null; is_active: boolean;
  created_at: string; updated_at: string; first_used_at: string | null;
};
type Params = { q?: string; status?: string; page?: string };

/**
 * Rate cards (0068): named price lists, each assigned to as many customers as
 * it fits (requirements 2.1 and 2.9).
 *
 * Gated on `pricing.read`, the role list `can_read_pricing()` reads — a role that
 * could open this screen and read zero rows would see a laundry with no rate
 * cards, which is the wrong answer looking like the right one.
 *
 * **Standard is pinned first and is not a row of this table**: it is the usual
 * list in `laundry_prices`, what every customer on no card pays, edited on
 * Billing › Laundry prices.
 */
export default async function RateCardsPage({ searchParams }: { searchParams: Promise<Params> }) {
  const params = await searchParams;
  const session = await requireCapability("pricing.read");
  const writable = can(session.role, "pricing.write");
  const supabase = await createClient();
  const page = pageFrom(params.page);
  const [from, to] = rangeFor(page);
  const status = RATE_CARD_STATUSES.includes(params.status as never) ? params.status : undefined;
  const term = orSearchTerm(params.q);

  // Searching by customer name (2.9): the cards those customers are on. Named by
  // tenant (§23) like every read here.
  let cardIdsByCustomer: string[] = [];
  if (term) {
    const { data } = await supabase.from("customers").select("rate_card_id")
      .eq("tenant_id", session.tenantId).not("rate_card_id", "is", null)
      .or(`business_name.ilike.%${term}%,trading_name.ilike.%${term}%,customer_number.ilike.%${term}%`)
      .limit(500)
      .returns<Array<{ rate_card_id: string }>>();
    cardIdsByCustomer = [...new Set((data ?? []).map((row) => row.rate_card_id))];
  }

  let query = supabase.from("rate_cards")
    .select("id, code, name, description, is_active, created_at, updated_at, first_used_at", { count: "exact" })
    .eq("tenant_id", session.tenantId)
    .order("name")
    .range(from, to);
  if (status === "active") query = query.eq("is_active", true);
  if (status === "inactive") query = query.eq("is_active", false);
  if (term) {
    const byCard = `name.ilike.%${term}%,code.ilike.%${term}%`;
    query = query.or(cardIdsByCustomer.length > 0
      ? `${byCard},id.in.(${cardIdsByCustomer.join(",")})` : byCard);
  }

  const [{ data: cards, count }, { data: totals }, { count: standardCustomers }] = await Promise.all([
    query.returns<CardRow[]>(),
    supabase.from("rate_cards").select("is_active").eq("tenant_id", session.tenantId)
      .returns<Array<{ is_active: boolean }>>(),
    supabase.from("customers").select("id", { count: "exact", head: true })
      .eq("tenant_id", session.tenantId).is("rate_card_id", null).is("deleted_at", null),
  ]);

  // Customers and prices on the cards on this page only — one read each, not one
  // per card, so a page of 25 cards is three queries whatever the laundry holds.
  const pageIds = (cards ?? []).map((card) => card.id);
  const [{ data: assigned }, { data: priced }] = pageIds.length === 0
    ? [{ data: [] }, { data: [] }]
    : await Promise.all([
        supabase.from("customers").select("rate_card_id")
          .eq("tenant_id", session.tenantId).in("rate_card_id", pageIds).is("deleted_at", null)
          .returns<Array<{ rate_card_id: string }>>(),
        supabase.from("rate_card_prices").select("rate_card_id")
          .eq("tenant_id", session.tenantId).in("rate_card_id", pageIds)
          .returns<Array<{ rate_card_id: string }>>(),
      ]);
  const tally = (rows: Array<{ rate_card_id: string }> | null) => {
    const map = new Map<string, number>();
    for (const row of rows ?? []) map.set(row.rate_card_id, (map.get(row.rate_card_id) ?? 0) + 1);
    return map;
  };
  const customersOn = tally(assigned as Array<{ rate_card_id: string }> | null);
  const pricesOn = tally(priced as Array<{ rate_card_id: string }> | null);

  const activeCount = (totals ?? []).filter((row) => row.is_active).length;
  const allCount = (totals ?? []).length;
  const filtered = isFiltered(params, ["q", "status"]);

  return (
    <PageContainer>
      <div className="space-y-6">
        <PageHeader
          title="Rate cards"
          description="Named price lists — such as salon or hotel rates — that customers are put on."
          actions={writable
            ? <ButtonLink href="/invoices/rate-cards/import" variant="secondary">Import from a spreadsheet</ButtonLink>
            : null}
        />

        <Notice tone="info">
          A customer is charged their rate card&rsquo;s price for each item code; a code the card
          leaves blank charges the Standard price. A customer on no card pays Standard. Choose a
          customer&rsquo;s card under <strong>Assigned rate card</strong> on their page. A price change
          applies to jobs from then on — jobs already priced keep their price.
        </Notice>

        <Card title="Standard (default)" description="Your usual prices — what every customer on no rate card pays.">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span>
              {counted(standardCustomers ?? 0, "customer")} on Standard (no rate card assigned).{" "}
              <Link href="/customers?ratecard=none" className="text-primary hover:underline">See them</Link>
            </span>
            <ButtonLink href="/invoices/prices" variant="secondary">Open Standard prices</ButtonLink>
          </div>
        </Card>

        <Card title="Your rate cards">
          <div className="space-y-4">
            <ListControls
              action="/invoices/rate-cards"
              q={params.q}
              placeholder="Search a card, a code or a customer…"
              params={params}
              filterKeys={["q", "status"]}
              chips={
                <FilterChips basePath="/invoices/rate-cards" params={params} name="status" label="Status"
                             allCount={allCount}
                             options={[
                               { value: "active", label: "Active", count: activeCount },
                               { value: "inactive", label: "Inactive", count: allCount - activeCount },
                             ]} />
              }
              summary={
                <FilterSummary basePath="/invoices/rate-cards" shown={count ?? 0} total={allCount}
                               noun="rate card" filtered={filtered} />
              }
            />
            <DataTable
              bare
              label="Rate cards"
              rows={cards ?? []}
              empty={
                <EmptyState
                  title={filtered ? "No rate cards match" : "No rate cards yet"}
                  description={filtered
                    ? "Try another search, or clear the filters."
                    : writable ? "Make one below, or import them from a spreadsheet." : "The Owner or the Office manager can make one."}
                />
              }
              columns={[
                {
                  header: "Rate card",
                  cell: (row) => (
                    <span className="min-w-0">
                      <Link href={`/invoices/rate-cards/${row.id}`}
                            className="inline-flex min-h-9 items-center font-medium text-primary hover:underline">
                        {row.name}
                      </Link>
                      <span className="block text-xs text-muted-foreground">
                        {row.code}{row.description ? ` · ${row.description}` : ""}
                      </span>
                    </span>
                  ),
                },
                {
                  header: "Status",
                  cell: (row) => row.is_active ? <Badge tone="success">Active</Badge> : <Badge tone="neutral">Inactive</Badge>,
                },
                { header: "Customers", cell: (row) => counted(customersOn.get(row.id) ?? 0, "customer"), align: "right" },
                { header: "Codes priced", cell: (row) => counted(pricesOn.get(row.id) ?? 0, "code"), align: "right", hideBelow: "sm" },
                { header: "Created", cell: (row) => formatDate(row.created_at), hideBelow: "md" },
                { header: "Last changed", cell: (row) => formatDate(row.updated_at), hideBelow: "md" },
                ...(writable ? [{
                  header: "Delete", align: "right" as const,
                  cell: (row: CardRow) => (
                    <DeleteRateCardButton
                      id={row.id} name={row.name} action={deleteRateCard}
                      returnTo={filterHref("/invoices/rate-cards", params, {})}
                      blocked={rateCardDeleteBlock(customersOn.get(row.id) ?? 0, row.first_used_at)} />
                  ),
                }] : []),
              ]}
            />
            <Pagination page={page} total={count ?? 0} params={params} basePath="/invoices/rate-cards" />
          </div>
        </Card>

        {writable ? (
          <Card title="New rate card"
                description="Starts empty: every code charges the Standard price until you set the ones that differ. To start from another card, open it and press Duplicate.">
            <form action={createRateCard} className="grid gap-4">
              <Field label="Name" name="name" required
                     hint={`Up to ${RATE_CARD_NAME_MAX} characters, and different from your other cards.`}>
                <Input name="name" required placeholder="Salon rates" />
              </Field>
              <Field label="Description" name="description" hint="Optional — who it is for, or when it was agreed.">
                <Textarea name="description" rows={2} />
              </Field>
              <div>
                <SubmitButton size="md">Create rate card</SubmitButton>
              </div>
            </form>
          </Card>
        ) : null}
      </div>
    </PageContainer>
  );
}

import Link from "next/link";
import { requireCapability } from "@/lib/auth/context";
import { createClient } from "@/lib/supabase/server";
import { can } from "@/lib/roles";
import { counted } from "@/lib/format";
import { Card, DataTable, EmptyState, Notice, PageContainer, PageHeader } from "@/components/ui";
import { Field, Input, SubmitButton, Textarea } from "@/components/form";
import { RATE_CARD_NAME_MAX } from "@/lib/domain/rate-cards";
import { createRateCard } from "./actions";

export const metadata = { title: "Rate cards" };
export const dynamic = "force-dynamic";

type CardRow = {
  id: string; name: string; notes: string | null;
  customers: number; prices: number;
};

/**
 * Rate cards (0068): named price lists, each assigned to as many customers as
 * it fits.
 *
 * Gated on `pricing.read`, the role list `can_read_pricing()` reads in the
 * database — a role that could open this screen and read zero rows would see a
 * laundry with no rate cards, which is the wrong answer looking like the right
 * one.
 */
export default async function RateCardsPage() {
  const session = await requireCapability("pricing.read");
  const writable = can(session.role, "pricing.write");
  const supabase = await createClient();

  // Three reads, all naming the tenant (§23). Counted here rather than through
  // embeds, so a customer list the caller cannot read degrades to a zero and not
  // to a failed page.
  const [{ data: cards }, { data: assigned }, { data: priced }] = await Promise.all([
    supabase.from("rate_cards").select("id, name, notes")
      .eq("tenant_id", session.tenantId).order("name")
      .returns<Array<{ id: string; name: string; notes: string | null }>>(),
    supabase.from("customers").select("rate_card_id")
      .eq("tenant_id", session.tenantId).not("rate_card_id", "is", null)
      .returns<Array<{ rate_card_id: string }>>(),
    supabase.from("rate_card_prices").select("rate_card_id")
      .eq("tenant_id", session.tenantId)
      .returns<Array<{ rate_card_id: string }>>(),
  ]);

  const tally = (rows: Array<{ rate_card_id: string }> | null) => {
    const map = new Map<string, number>();
    for (const row of rows ?? []) map.set(row.rate_card_id, (map.get(row.rate_card_id) ?? 0) + 1);
    return map;
  };
  const customersOn = tally(assigned);
  const pricesOn = tally(priced);
  const rows: CardRow[] = (cards ?? []).map((card) => ({
    ...card, customers: customersOn.get(card.id) ?? 0, prices: pricesOn.get(card.id) ?? 0,
  }));

  return (
    <PageContainer width="form">
      <div className="space-y-6">
        <PageHeader
          title="Rate cards"
          description="Named price lists — such as salon or hotel rates — that you can put any customer on."
        />

        <Notice tone="info">
          A customer on a rate card is charged its price for each item code. Their own prices still
          win, and any code the card leaves blank falls back to your usual price. Put a customer on a
          card from the <strong>Billing &amp; pricing</strong> card on their page.
        </Notice>

        <Card title="Your rate cards">
          <DataTable
            bare
            label="Rate cards"
            rows={rows}
            empty={
              <EmptyState
                title="No rate cards yet"
                description={writable
                  ? "Make one below, price it, then put customers on it."
                  : "The Owner or the Office manager can make one."}
              />
            }
            columns={[
              {
                header: "Name",
                cell: (row) => (
                  <span className="min-w-0">
                    <Link href={`/invoices/rate-cards/${row.id}`}
                          className="inline-flex min-h-9 items-center font-medium text-primary hover:underline">
                      {row.name}
                    </Link>
                    {row.notes ? <span className="block text-xs text-muted-foreground">{row.notes}</span> : null}
                  </span>
                ),
              },
              { header: "Item codes priced", cell: (row) => counted(row.prices, "code"), align: "right" },
              { header: "Customers on it", cell: (row) => counted(row.customers, "customer"), align: "right" },
            ]}
          />
        </Card>

        {writable ? (
          <Card title="New rate card" description="Give it a name your staff will recognise on a customer's page.">
            <form action={createRateCard} className="grid gap-4">
              <Field label="Name" name="name" required
                     hint={`Up to ${RATE_CARD_NAME_MAX} characters, and different from your other cards.`}>
                <Input name="name" required placeholder="Salon rates" />
              </Field>
              <Field label="Notes" name="notes" hint="Optional — who it is for, or when it was agreed.">
                <Textarea name="notes" rows={2} />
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

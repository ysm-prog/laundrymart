import { requireCapability } from "@/lib/auth/context";
import { createClient } from "@/lib/supabase/server";
import { Card, Notice, PageContainer, PageHeader } from "@/components/ui";
import { importRateCards } from "../actions";
import { RateCardImportForm } from "./import-form";

export const metadata = { title: "Import rate cards" };
export const dynamic = "force-dynamic";

/**
 * Import rate cards from a spreadsheet (requirement 2.11). `pricing.write`, like
 * every other change to a card. The item list and the existing card names are
 * handed to the browser for the dry run; both are this laundry's (§23).
 */
export default async function ImportRateCardsPage() {
  const session = await requireCapability("pricing.write");
  const supabase = await createClient();
  const [{ data: items }, { data: cards }] = await Promise.all([
    supabase.from("items").select("id, item_code").eq("tenant_id", session.tenantId)
      .is("deleted_at", null).returns<Array<{ id: string; item_code: string | null }>>(),
    supabase.from("rate_cards").select("id, name").eq("tenant_id", session.tenantId)
      .returns<Array<{ id: string; name: string }>>(),
  ]);

  return (
    <PageContainer width="form">
      <div className="space-y-6">
        <PageHeader
          title="Import rate cards"
          description="Create or update many rate cards at once from a spreadsheet."
          back={{ href: "/invoices/rate-cards", label: "All rate cards" }}
        />

        <Card title="How to lay out the file">
          <div className="space-y-3 text-sm">
            <p>
              Item codes down the first column, and one column per rate card with its name in the
              header row. Save it as <strong>CSV</strong>.
            </p>
            <pre className="overflow-x-auto rounded-lg border bg-surface-muted p-3 text-xs">{`Item code,Salon rates,Hotel rates,Hotel rates (rental)
TW,0.25,0.30,0.35
BT,2.00,2.50,
LOT,35,45,`}</pre>
            <ul className="list-disc space-y-1 pl-5">
              <li>Prices are what the customer pays, <strong>GST included</strong>.</li>
              <li>The <strong>LOT</strong> row sets each card&rsquo;s Laundry by Lot price, <strong>excluding GST</strong>.</li>
              <li>A column headed &ldquo;… (rental)&rdquo; is that card&rsquo;s price for rental laundry.</li>
              <li>A <strong>blank cell changes nothing</strong>. A card that does not exist yet is created.</li>
              <li>Customers are not assigned here — choose each customer&rsquo;s card on their page.</li>
            </ul>
          </div>
        </Card>

        <Notice tone="info">
          You will see what the file would do before anything is saved.
        </Notice>

        <RateCardImportForm items={items ?? []} cards={cards ?? []} action={importRateCards} />
      </div>
    </PageContainer>
  );
}

import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { money } from "@/lib/format";
import {
  BILLING_METHODS, BILLING_METHOD_BLURBS, BILLING_METHOD_LABELS, isBillingMethod,
} from "@/lib/domain/billing";
import { CHARGE_TYPE_LABELS, type ChargeType } from "@/lib/domain/pricing";
import { ITEM_TYPE_LABELS, type ItemType } from "@/lib/domain/laundry-orders";
import { Badge, Card, DataTable, EmptyState, Notice } from "@/components/ui";
import { Checkbox, Field, Input, Select, SubmitButton } from "@/components/form";
import { updateCustomerBilling } from "../billing-actions";

/**
 * Billing & Pricing for one customer.
 *
 * Six answers, in the order somebody setting a customer up would give them:
 * which rate card prices them, how their work turns into invoices, where the
 * invoice goes, when it falls due, what they are called in Xero, and — read-only
 * underneath — the customer-specific rates the rate card actually carries.
 *
 * **This whole section is `billing.read`, and that is enforced in the database
 * too.** `service_agreement_lines` is where a customer's negotiated prices live,
 * and migration 0017 narrows its read policy to `can_read_pricing()`. So the
 * rates table below is not merely hidden from a dispatcher — their session reads
 * zero rows from it, and the section is not rendered for them at all.
 *
 * The one thing this screen deliberately cannot do is change a price that has
 * already been charged. Rate cards are versions of a service agreement, so a new
 * price is a new version; every job approved before today keeps the frozen
 * snapshot it was approved with.
 */
export async function BillingAndPricing({
  customerId, tenantId, writable,
}: { customerId: string; tenantId: string; writable: boolean }) {
  const supabase = await createClient();

  const { data: customer } = await supabase
    .from("customers")
    .select("id, billing_method, rate_card_agreement_id, rate_card_id, billing_email, payment_terms_days, " +
            "xero_contact_id, xero_contact_name, auto_approve")
    .eq("tenant_id", tenantId)
    .eq("id", customerId)
    .maybeSingle<{
      id: string; billing_method: string; rate_card_agreement_id: string | null;
      rate_card_id: string | null;
      billing_email: string | null; payment_terms_days: number;
      xero_contact_id: string | null; xero_contact_name: string | null;
      auto_approve: boolean | null;
    }>();
  if (!customer) return null;

  // Every agreement version this customer holds is a candidate rate card. Newest
  // first, because the current price is the one being looked for.
  const { data: agreements } = await supabase
    .from("service_agreements")
    .select("id, agreement_number, version, status, start_date")
    .eq("customer_id", customerId)
    .is("deleted_at", null)
    .order("start_date", { ascending: false })
    .returns<Array<{
      id: string; agreement_number: string; version: number; status: string; start_date: string;
    }>>();

  const rateCard = (agreements ?? []).find((row) => row.id === customer.rate_card_agreement_id);

  // The laundry's named rate cards (0068). Named by tenant (§23): the id chosen
  // here is posted straight back into a write scoped to one laundry.
  const { data: priceCards } = await supabase
    .from("rate_cards")
    .select("id, code, name, is_active")
    .eq("tenant_id", tenantId)
    .order("name")
    .returns<Array<{ id: string; code: string; name: string; is_active: boolean }>>();
  const priceCard = (priceCards ?? []).find((card) => card.id === customer.rate_card_id) ?? null;
  // An inactive card cannot be newly assigned (decision 3, refused by 0068's
  // guard too), but the one the customer is already on stays in the list —
  // otherwise the select would show nothing chosen and the next save would
  // silently move them to Standard.
  const assignable = (priceCards ?? []).filter((card) => card.is_active || card.id === customer.rate_card_id);

  const { data: rates } = customer.rate_card_agreement_id
    ? await supabase
        .from("service_agreement_lines")
        .select("id, charge_type, pricing_model, unit_price, percentage, included_quantity, " +
                "taxable, laundry_item_type, items(name, sku)")
        .eq("agreement_id", customer.rate_card_agreement_id)
        .returns<Array<{
          id: string; charge_type: string; pricing_model: string; unit_price: number;
          percentage: number | null; included_quantity: number; taxable: boolean;
          laundry_item_type: string | null; items: { name: string; sku: string } | null;
        }>>()
    : { data: [] };

  const method = isBillingMethod(customer.billing_method) ? customer.billing_method : "manual";

  return (
    <Card
      title={"Billing & pricing"}
      description="What this customer is charged, and how that becomes an invoice."
    >
      {writable ? (
        <form action={updateCustomerBilling} className="grid gap-4 sm:grid-cols-2">
          <input type="hidden" name="id" value={customerId} />

          <Field
            label="Assigned rate card"
            name="rate_card_id"
            hint={assignable.length === 0
              ? "You have no rate cards yet. Make one under Rate Card in the menu, then choose it here."
              : priceCard && !priceCard.is_active
                ? "Their card is inactive: they keep its prices until you choose another."
                : "Prices every future job for this customer, at every location. Changing it never alters a job already priced or an invoice already raised."}
          >
            <Select
              name="rate_card_id"
              defaultValue={customer.rate_card_id}
              placeholder="Standard prices (no rate card)"
              options={assignable.map((card) => ({
                value: card.id,
                label: `${card.name} (${card.code})${card.is_active ? "" : " — inactive"}`,
              }))}
            />
          </Field>

          <Field
            label="Contract rates"
            name="rate_card_agreement_id"
            hint="Rates agreed in one of this customer's contracts. They beat every price list. Most customers need none."
          >
            <Select
              name="rate_card_agreement_id"
              defaultValue={customer.rate_card_agreement_id}
              placeholder="No contract rates"
              options={(agreements ?? []).map((row) => ({
                value: row.id,
                label: `${row.agreement_number} v${row.version} · ${row.status}`,
              }))}
            />
          </Field>

          <Field
            label="Billing method"
            name="billing_method"
            hint={BILLING_METHOD_BLURBS[method]}
          >
            <Select
              name="billing_method"
              defaultValue={method}
              options={BILLING_METHODS.map((value) => ({
                value, label: BILLING_METHOD_LABELS[value],
              }))}
            />
          </Field>

          <Field
            label="Invoice email"
            name="billing_email"
            hint="Where invoices are emailed. The address used is stamped on each invoice as it is sent."
          >
            <Input name="billing_email" type="email" defaultValue={customer.billing_email} />
          </Field>

          <Field label="Payment terms" name="payment_terms_days" hint="Days from issue until the invoice falls due.">
            <Input name="payment_terms_days" type="number" min={0} inputMode="numeric"
                   defaultValue={customer.payment_terms_days} />
          </Field>

          <Field
            label="Xero customer"
            name="xero_contact_name"
            hint="Filled in automatically the first time one of their bills reaches Xero. You only need to type it if you are matching up a customer who is already there."
          >
            <Input name="xero_contact_name" defaultValue={customer.xero_contact_name}
                   placeholder="Contact name as it reads in Xero" />
          </Field>

          <Field label="Xero contact ID" name="xero_contact_id">
            <Input name="xero_contact_id" defaultValue={customer.xero_contact_id}
                   placeholder="00000000-0000-0000-0000-000000000000" />
          </Field>

          {/* Brief 2.3. Only ever approves a job priced entirely from the rate card
              or the price list — and only while Settings › Automation has it on. */}
          <div className="sm:col-span-2">
            <Checkbox name="auto_approve" defaultChecked={customer.auto_approve !== false}
                      label="Approve this customer's jobs automatically when every line comes from their rates" />
          </div>

          <div className="sm:col-span-2">
            <SubmitButton size="md">Save billing settings</SubmitButton>
          </div>
        </form>
      ) : (
        <dl className="grid gap-2 text-sm sm:grid-cols-2">
          <ReadRow label="Assigned rate card"
                   value={priceCard ? `${priceCard.name} (${priceCard.code})${priceCard.is_active ? "" : " — inactive"}` : "Standard prices"} />
          <ReadRow label="Contract rates"
                   value={rateCard ? `${rateCard.agreement_number} v${rateCard.version}` : "None"} />
          <ReadRow label="Billing method" value={BILLING_METHOD_LABELS[method]} />
          <ReadRow label="Invoice email" value={customer.billing_email ?? "—"} />
          <ReadRow label="Payment terms" value={`${customer.payment_terms_days} days`} />
          <ReadRow label="Xero customer" value={customer.xero_contact_name ?? "Not linked"} />
          <ReadRow label="Automatic approval"
                   value={customer.auto_approve === false ? "Off — a person approves every job" : "On"} />
        </dl>
      )}

      <div className="mt-6 border-t pt-5">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold">Contract rates</h3>
            <p className="text-sm text-muted-foreground">
              {rateCard
                ? <>The priced lines on {rateCard.agreement_number} v{rateCard.version}.</>
                : priceCard
                  ? <>Priced from their rate card <strong>{priceCard.name}</strong>, then Standard for any code it leaves blank.</>
                  : "Priced from Standard, your usual prices."}
            </p>
          </div>
          <div className="flex flex-wrap gap-x-4">
            {priceCard ? (
              <Link href={`/invoices/rate-cards/${priceCard.id}`}
                    className="inline-flex min-h-9 items-center text-sm text-primary hover:underline">
                Open the rate card
              </Link>
            ) : null}
            {rateCard ? (
              <Link href={`/agreements/${rateCard.id}`}
                    className="inline-flex min-h-9 items-center text-sm text-primary hover:underline">
                Open the contract
              </Link>
            ) : null}
          </div>
        </div>

        <DataTable
          bare
          label="Contract rates"
          rows={rates ?? []}
          empty={
            <EmptyState
              title={rateCard ? "This contract has no priced lines" : "No contract rates"}
              description={
                rateCard
                  ? "Nothing on the contract prices their laundry, so their price lists answer instead."
                  : "Completed jobs are priced from their rate card, then Standard (Billing › Laundry prices)."
              }
            />
          }
          columns={[
            {
              header: "Applies to",
              cell: (row) => (
                <span className="flex flex-wrap items-center gap-1.5">
                  {row.laundry_item_type
                    ? <>{ITEM_TYPE_LABELS[row.laundry_item_type as ItemType] ?? row.laundry_item_type}</>
                    : <>{row.items?.name ?? "Agreement charge"}</>}
                  {/* A line with no laundry item type prices the laundry's own
                      linen on rental, and never a bag at the counter — worth
                      saying, because "why wasn't this job priced?" is otherwise
                      a puzzle with the answer sitting in this column. */}
                  {row.laundry_item_type
                    ? null
                    : <Badge tone="neutral">Not counter laundry</Badge>}
                </span>
              ),
            },
            {
              header: "Charge",
              cell: (row) => CHARGE_TYPE_LABELS[row.charge_type as ChargeType] ?? row.charge_type,
              hideBelow: "sm",
            },
            { header: "Basis", cell: (row) => row.pricing_model.replace(/_/g, " "), hideBelow: "md" },
            {
              header: "Included",
              cell: (row) => (Number(row.included_quantity) > 0 ? row.included_quantity : "—"),
              align: "right",
              hideBelow: "lg",
            },
            {
              header: "Rate",
              cell: (row) => (row.pricing_model === "percentage"
                ? `${row.percentage ?? 0}%`
                : money(row.unit_price)),
              align: "right",
            },
          ]}
        />
      </div>

      {customer.xero_contact_id || customer.xero_contact_name ? (
        <div className="mt-5">
          <Notice tone="info">
            This is how this customer is matched up in Xero. Bills raised here are sent across
            on their own once your laundry is connected to Xero, so in most cases there is
            nothing to fill in.
          </Notice>
        </div>
      ) : null}
    </Card>
  );
}

function ReadRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium">{value}</dd>
    </div>
  );
}

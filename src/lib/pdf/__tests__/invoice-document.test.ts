import { describe, expect, it } from "vitest";
import { invoiceFileName, renderInvoicePdf } from "../render";
import { buildInvoiceEmail, escapeHtml } from "@/lib/email/invoice-email";
import type { InvoicePdfData } from "../invoice-data";

const data: InvoicePdfData = {
  tenant: {
    name: "Harbour Linen Co", abn: "51824753556", gstRate: 0.1,
    profile: {
      addressLines: ["1 Mill Road", "Adelaide SA 5000"], phone: null, email: null, website: null,
      bankAccountName: "Harbour Linen Co", bsb: "062-000", accountNumber: "12345678", logoPath: null, replyToEmail: null,
    },
  },
  customer: {
    business_name: "Bondi Bistro",
    customer_number: "CUST00042",
    abn: "12 345 678 901",
    billing_email: "accounts@bondibistro.com.au",
    address: ["12 Campbell Parade", "Bondi Beach NSW 2026"],
  },
  invoice: {
    id: "8f14e45f-ceea-467a-9dfd-1a2b3c4d5e6f",
    invoice_number: "INV00042",
    invoice_type: "consolidated",
    status: "issued",
    issue_date: "2026-07-31",
    due_date: "2026-08-14",
    period_start: "2026-07-01",
    period_end: "2026-07-31",
    purchase_order_number: "PO-9912",
    payment_terms_days: 14,
    subtotal: 480,
    tax_amount: 48,
    total: 528,
    amount_paid: 100,
    amount_credited: 0,
    balance: 428,
    currency: "AUD",
    notes: "Thanks for your business.",
  },
  lines: [
    { description: "Bath Towel — 400 × 2026-07-01 to 2026-07-31", charge_type: "rental",
      quantity: 400, unit_price: 0.55, amount: 220, taxable: true },
    { description: "Bulk wash — 260 kg over 4 collection(s)", charge_type: "weight_charge",
      quantity: 260, unit_price: 1, amount: 260, taxable: true },
  ],
  // A consolidated invoice: the lines above are rolled up per item, and this is
  // the per-job detail that has to travel with the PDF.
  breakdown: {
    jobCount: 2,
    weeks: [
      {
        weekStart: "2026-07-06",
        total: 300,
        jobs: [
          {
            jobId: "job-1", orderNumber: "LJ00021", date: "2026-07-07", total: 300,
            items: [{ description: "Bath Towel", charge_type: "rental", quantity: 220,
                      unit_price: 0.55, amount: 121, source_item_id: "item-1",
                      source_laundry_item_type: null }],
          },
        ],
      },
      {
        weekStart: "2026-07-13",
        total: 180,
        jobs: [
          {
            jobId: "job-2", orderNumber: "LJ00028", date: "2026-07-14", total: 180,
            items: [{ description: "Bath Towel", charge_type: "rental", quantity: 180,
                      unit_price: 0.55, amount: 99, source_item_id: "item-1",
                      source_laundry_item_type: null }],
          },
        ],
      },
    ],
    totals: [
      { key: "item:item-1", description: "Bath Towel", source_item_id: "item-1",
        source_laundry_item_type: null, quantity: 400, amount: 220 },
    ],
  },
};

describe("renderInvoicePdf", () => {
  it("renders a real PDF", async () => {
    const buffer = await renderInvoicePdf(data);
    // %PDF- magic bytes, and an %%EOF trailer: proof it is a complete document
    // and not a truncated stream.
    expect(buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    expect(buffer.subarray(-1024).toString("latin1")).toContain("%%EOF");
    expect(buffer.byteLength).toBeGreaterThan(1000);
  }, 30_000);

  it("renders an invoice with no lines rather than failing", async () => {
    const buffer = await renderInvoicePdf({ ...data, lines: [] });
    expect(buffer.subarray(0, 5).toString("latin1")).toBe("%PDF-");
  }, 30_000);
});

describe("invoiceFileName", () => {
  it("keeps the invoice number and strips anything path-unsafe", () => {
    expect(invoiceFileName("INV00042")).toBe("INV00042.pdf");
    expect(invoiceFileName("../../etc/passwd")).toBe("etcpasswd.pdf");
    expect(invoiceFileName("///")).toBe("invoice.pdf");
  });
});

describe("buildInvoiceEmail", () => {
  it("leads with the invoice number and the total", () => {
    const { subject } = buildInvoiceEmail(data);
    expect(subject).toContain("INV00042");
    expect(subject).toContain("528");
  });

  it("asks for the outstanding balance, not the total, when part paid", () => {
    const { text } = buildInvoiceEmail(data);
    expect(text).toContain("Amount due: $428.00");
    expect(text).toContain("Due date: 14/08/2026");
  });

  it("says nothing is owed once the invoice is settled", () => {
    const settled = { ...data, invoice: { ...data.invoice, amount_paid: 528, balance: 0 } };
    const { text, html } = buildInvoiceEmail(settled);
    expect(text).toContain("paid in full");
    expect(html).toContain("paid in full");
    expect(text).not.toContain("Amount due");
  });

  it("escapes customer names instead of injecting them as markup", () => {
    const hostile = {
      ...data,
      customer: { ...data.customer, business_name: "<script>alert(1)</script> & Co" },
    };
    const { html } = buildInvoiceEmail(hostile);
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp; Co");
  });
});

describe("escapeHtml", () => {
  it("escapes every character that can break out of markup", () => {
    expect(escapeHtml(`<&>"'`)).toBe("&lt;&amp;&gt;&quot;&#39;");
  });
});

describe("the service breakdown on a consolidated PDF", () => {
  it("carries the per-job detail behind the rolled-up lines", async () => {
    const pdf = await renderInvoicePdf(data);
    const text = pdf.toString("latin1");
    expect(pdf.byteLength).toBeGreaterThan(1000);
    // The rendered stream is compressed, so the assertion that earns its place
    // is that adding the breakdown changed the document rather than that a
    // particular string appears in it.
    const withoutBreakdown = await renderInvoicePdf({
      ...data, breakdown: { weeks: [], totals: [], jobCount: 0 },
    });
    expect(pdf.byteLength).toBeGreaterThan(withoutBreakdown.byteLength);
    expect(text.startsWith("%PDF")).toBe(true);
  });

  // Brief 1.10 (gap G15): a job's line now prints the item's name, not
  // "LJ00032 — Towels — 10", so the breakdown is the one place the job number
  // is read — and it has to be there on a one-job invoice too.
  it("prints the breakdown for a single-job invoice as well", async () => {
    const single = await renderInvoicePdf({
      ...data, breakdown: { ...data.breakdown, jobCount: 1, weeks: data.breakdown.weeks.slice(0, 1) },
    });
    const none = await renderInvoicePdf({
      ...data, breakdown: { weeks: [], totals: [], jobCount: 0 },
    });
    expect(single.byteLength).toBeGreaterThan(none.byteLength);
  });
});

describe("customer copy (2026-10-12 end-to-end gaps)", () => {
  it("tells the customer how to pay, quoting the invoice number", () => {
    const { text, html } = buildInvoiceEmail(data);
    expect(text).toContain("BSB: 062-000");
    expect(text).toContain("Please quote INV00042 as the payment reference.");
    expect(html).toContain("062-000");
  });

  it("labels the total as including GST", () => {
    expect(buildInvoiceEmail(data).text).toContain("Total (inc GST): $528.00");
  });

  it("prints no ledger code and no internal charge type on the PDF", async () => {
    const { readFileSync } = await import("node:fs");
    const source = readFileSync(new URL("../invoice-document.tsx", import.meta.url), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "");
    expect(source).not.toMatch(/line\.account_code/);
    expect(source).not.toMatch(/CHARGE_TYPE_LABELS/);
  });
});

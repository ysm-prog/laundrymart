import { describe, expect, it } from "vitest";
import {
  EMPTY_PROFILE, looksLikeEmail, parseInvoiceProfile, replyToAddress,
} from "@/lib/domain/invoice-profile";

/**
 * Where a customer's reply lands. Mail leaves from the deployment's no-reply
 * address, so this is the only thing standing between a customer pressing Reply
 * on an invoice and their answer reaching nobody.
 */
describe("replyToAddress", () => {
  it("uses the laundry's own reply-to address first", () => {
    expect(replyToAddress({ replyToEmail: "office@ats.example", email: "accounts@ats.example" }))
      .toBe("office@ats.example");
  });

  it("falls back to the accounts email, which every invoice prints as Send Remittance To", () => {
    expect(replyToAddress({ replyToEmail: null, email: "accounts@ats.example" })).toBe("accounts@ats.example");
  });

  it("answers null when the laundry has given neither, so the deployment default applies", () => {
    expect(replyToAddress({ replyToEmail: null, email: null })).toBeNull();
    expect(replyToAddress(EMPTY_PROFILE)).toBeNull();
  });

  it("skips an address that would make the provider refuse the whole message", () => {
    expect(replyToAddress({ replyToEmail: "not an email", email: "accounts@ats.example" }))
      .toBe("accounts@ats.example");
    expect(replyToAddress({ replyToEmail: "  ", email: "accounts at ats" })).toBeNull();
  });

  it("trims what was typed", () => {
    expect(replyToAddress({ replyToEmail: "  office@ats.example ", email: null })).toBe("office@ats.example");
  });
});

describe("the stored profile carries the reply-to address", () => {
  it("reads it back out of tenants.settings", () => {
    const profile = parseInvoiceProfile({ invoiceProfile: { replyToEmail: " office@ats.example " } });
    expect(profile.replyToEmail).toBe("office@ats.example");
  });

  it("reads a profile saved before the field existed as having none", () => {
    expect(parseInvoiceProfile({ invoiceProfile: { email: "accounts@ats.example" } }).replyToEmail).toBeNull();
  });
});

describe("looksLikeEmail", () => {
  it.each(["a@b.co", "accounts@adelaidetowelservice.com.au", "first.last+bills@x.example"])("accepts %s", (v) => {
    expect(looksLikeEmail(v)).toBe(true);
  });
  it.each(["", "a@b", "a b@c.com", "@c.com", "a@.", "AdelaideRotary@HelpThe Kids.com.au"])("refuses %s", (v) => {
    expect(looksLikeEmail(v)).toBe(false);
  });
});

/**
 * The seam between the settings form and the action that saves it, read from
 * source because both reach Supabase at module scope. A field name posted by one
 * and not read by the other is a setting that says "saved" and stores nothing.
 */
describe("the Settings › Invoicing seam", () => {
  it("posts reply_to_email and the action stores it as replyToEmail", async () => {
    const { readFileSync } = await import("node:fs");
    const page = readFileSync("src/app/(app)/admin/invoicing/page.tsx", "utf8");
    const action = readFileSync("src/app/(app)/admin/invoicing/actions.ts", "utf8");
    expect(page).toMatch(/<Input name="reply_to_email"/);
    expect(action).toMatch(/reply_to_email: line/);
    expect(action).toMatch(/replyToEmail: d\.reply_to_email \|\| null/);
  });

  it("every customer-facing sender passes the laundry's reply-to address", async () => {
    const { readFileSync } = await import("node:fs");
    for (const file of [
      "src/lib/invoices/send.ts",
      "src/lib/invoices/statement.ts",
      "src/lib/notifications/delivery-confirmation.ts",
      "src/app/api/notifications/sweep/route.ts",
      "src/app/(app)/admin/notifications/actions.ts",
    ]) {
      expect(readFileSync(file, "utf8"), file).toMatch(/replyTo(:|,)\s*replyToAddress\(|replyTo,\n/);
    }
  });
});

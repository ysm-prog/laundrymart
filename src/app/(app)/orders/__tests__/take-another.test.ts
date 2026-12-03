import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TAKE_ANOTHER_FIELD, TAKE_ANOTHER_VALUE, answersFromForm, takeAnotherHref } from "../carry";

const root = join(__dirname, "../../../../..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const CUSTOMER = "8c2b996b-1111-4222-8333-944455556666";
const DRIVER = "9d3c007c-2222-4333-8444-a55566667777";

function posted(fields: Record<string, string>): FormData {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  return form;
}

describe("Create and take another (2026-12-03)", () => {
  it("lands on an empty form for the same customer, received the same day the same way", () => {
    const href = takeAnotherHref(answersFromForm(posted({
      customer_id: CUSTOMER, received_date: "2026-11-30", received_via: "customer_dropoff",
      expected_delivery_date: "2026-12-02", items: JSON.stringify([{ item_type: "towels" }]),
      booking_type: "lot", lot_count: "4", lot_notes: "blue bags",
    })));
    expect(href).toBe(`/orders/new?customer=${CUSTOMER}&received=2026-11-30&via=customer_dropoff`);
  });

  it("does not carry the last job's laundry, return date or lots — the next job is its own", () => {
    const href = takeAnotherHref(answersFromForm(posted({
      customer_id: CUSTOMER, received_date: "2026-11-30", received_via: "customer_dropoff",
      expected_delivery_date: "2026-12-02", items: "[]", booking_type: "lot", lot_count: "4",
    })));
    for (const key of ["rows=", "due=", "booking=", "lots=", "delivery="]) expect(href).not.toContain(key);
  });

  it("keeps a driver pickup's day and driver, which the next lot shares", () => {
    const href = takeAnotherHref(answersFromForm(posted({
      customer_id: CUSTOMER, received_date: "2026-11-30", received_via: "driver_pickup",
      pickup_date: "2026-11-30", pickup_driver_id: DRIVER,
    })));
    expect(href).toContain("via=driver_pickup");
    expect(href).toContain("picked=2026-11-30");
    expect(href).toContain(`collector=${DRIVER}`);
  });

  it("is a second button on the same form, and the action reads what it posts", () => {
    const form = read("src/app/(app)/orders/job-form.tsx");
    expect(form).toMatch(/name=\{TAKE_ANOTHER_FIELD\} value=\{TAKE_ANOTHER_VALUE\}/);
    // never on an edit, and never on a take-in from a collection (one job, 0050)
    expect(form).toMatch(/\{editing \|\| seed \? null : \(\s*<SubmitButton variant="secondary"/);
    const action = read("src/app/(app)/orders/actions.ts");
    expect(action).toMatch(/formData\.get\(TAKE_ANOTHER_FIELD\) === TAKE_ANOTHER_VALUE/);
    expect(action).toMatch(/takeAnotherHref\(answersFromForm\(formData\)\)/);
    expect([TAKE_ANOTHER_FIELD, TAKE_ANOTHER_VALUE]).toEqual(["then", "another"]);
  });

  it("the shared button posts its name and value", () => {
    expect(read("src/components/form.tsx")).toMatch(/name=\{name\} value=\{value\}/);
  });
});

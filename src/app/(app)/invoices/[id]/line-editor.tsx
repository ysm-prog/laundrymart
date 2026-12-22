"use client";

import { useEffect, useMemo, useState } from "react";
import type { InvoiceLine } from "@/lib/db/types";
import type { PickableAccount } from "@/lib/domain/accounts";
import {
  boxesFor, editBox, readBoxes, sameValues, type LineBoxes, type LineEdit,
} from "@/lib/domain/invoice-line-edits";
import { inclusiveTotals } from "@/lib/domain/pricing";
import { money } from "@/lib/format";
import { Button, CONTROL, cx } from "@/components/ui";
import { SubmitButton } from "@/components/form";
import { LineCoding } from "./line-coding";
import { HoldWhileUnsaved, setUnsavedLines } from "./unsaved";

type Action = (formData: FormData) => void | Promise<void>;

const FIELDS: ReadonlyArray<{ key: keyof LineBoxes; label: string; width: string }> = [
  { key: "quantity", label: "Quantity", width: "sm:w-24" },
  { key: "unit_price", label: "Unit price", width: "sm:w-28" },
  { key: "amount", label: "Amount", width: "sm:w-28" },
];

/**
 * The lines of a draft invoice, with their quantity, price and amount open to
 * change. Everything is composed here and saved at once, so a half-made change
 * never reaches the invoice; the totals underneath move as somebody types.
 *
 * Rendered with a `key` made from the saved figures, so a save starts it afresh.
 */
export function LineEditor({
  invoiceId, lines, accounts, gstRate, save, remove, code,
}: {
  invoiceId: string;
  lines: readonly InvoiceLine[];
  accounts: readonly PickableAccount[];
  gstRate: number;
  save: Action;
  remove: Action;
  code: Action;
}) {
  const [typed, setTyped] = useState<Record<string, LineBoxes>>({});

  const rows = useMemo(() => lines.map((line) => {
    const boxes = typed[line.id] ?? boxesFor(line);
    const read = typed[line.id] ? readBoxes(boxes) : { ok: true as const, values: line };
    return {
      line, boxes,
      error: read.ok ? null : read.error,
      values: read.ok ? read.values : line,
      changed: !read.ok || !sameValues(read.values, line),
    };
  }), [lines, typed]);

  const unsaved = rows.some((row) => row.changed);
  const invalid = rows.some((row) => row.error);
  const totals = inclusiveTotals(
    rows.map((row) => ({ amount: Number(row.values.amount), taxable: row.line.taxable })), gstRate);
  const edits: LineEdit[] = rows.filter((row) => row.changed && !row.error).map(({ line, values }) => ({
    id: line.id,
    quantity: Number(values.quantity), unit_price: Number(values.unit_price), amount: Number(values.amount),
    was_quantity: Number(line.quantity), was_unit_price: Number(line.unit_price), was_amount: Number(line.amount),
  }));

  useEffect(() => {
    setUnsavedLines(unsaved);
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
  useEffect(() => () => setUnsavedLines(false), []);

  const formId = `save-lines-${invoiceId}`;

  return (
    <div>
      <ul className="divide-y rounded-xl border">
        {rows.map(({ line, boxes, error, changed }) => (
          <li key={line.id} className={cx("p-4", changed && "bg-warning/5")}>
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 sm:flex-1">
                <p className="font-medium break-words">{line.description}</p>
                {line.generated_quantity != null ? (
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    Adjusted on this invoice. Was {Number(line.generated_quantity)} × {money(line.generated_unit_price)} = {money(line.generated_amount)}.
                  </p>
                ) : null}
                <div className="mt-1 flex flex-wrap items-center gap-1 print:hidden">
                  <HoldWhileUnsaved>
                    <LineCoding lineId={line.id} invoiceId={invoiceId} accounts={accounts}
                                accountId={line.gl_account_id} code={line.account_code}
                                description={line.description} action={code} />
                    <form action={remove}>
                      <input type="hidden" name="id" value={line.id} />
                      <input type="hidden" name="invoice_id" value={invoiceId} />
                      <Button variant="dangerGhost">Remove</Button>
                    </form>
                  </HoldWhileUnsaved>
                  {line.taxable ? null : <span className="px-2 text-xs text-muted-foreground">No GST</span>}
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2 sm:flex">
                {FIELDS.map((field) => (
                  <label key={field.key} className={cx("block min-w-0", field.width)}>
                    <span className="mb-1 block text-xs text-muted-foreground">{field.label}</span>
                    <input
                      form={formId} type="text" inputMode="decimal" autoComplete="off"
                      className={cx(CONTROL, "px-2 text-right tabular-nums")}
                      aria-label={`${field.label}, ${line.description}`}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? `line-error-${line.id}` : undefined}
                      value={boxes[field.key]}
                      onChange={(event) => {
                        const text = event.target.value;
                        setTyped((now) => ({
                          ...now, [line.id]: editBox(now[line.id] ?? boxesFor(line), field.key, text),
                        }));
                      }}
                    />
                  </label>
                ))}
              </div>
            </div>
            {error ? (
              <p id={`line-error-${line.id}`} role="alert" className="mt-2 text-sm text-danger sm:text-right">{error}</p>
            ) : null}
          </li>
        ))}
      </ul>

      <dl className="mt-4 ml-auto max-w-xs space-y-1 text-sm" aria-live="polite">
        <Total label="Subtotal (ex GST)" value={totals.total - totals.gst} />
        <Total label="GST" value={totals.gst} />
        <Total label="Total (inc GST)" value={totals.total} strong />
      </dl>

      {unsaved ? (
        <form id={formId} action={save}
              className="mt-4 flex flex-wrap items-center justify-end gap-3 rounded-xl border border-warning/40 bg-warning/5 p-3 print:hidden">
          <input type="hidden" name="invoice_id" value={invoiceId} />
          <input type="hidden" name="lines" value={JSON.stringify(edits)} />
          <p className="min-w-0 flex-1 basis-60 text-sm">
            Not saved yet. This changes this invoice only, not the job or the customer&rsquo;s usual prices.
          </p>
          <Button type="button" variant="ghost" onClick={() => setTyped({})}>Cancel changes</Button>
          <fieldset disabled={invalid} className="contents">
            <SubmitButton pendingLabel="Saving…">Save changes</SubmitButton>
          </fieldset>
        </form>
      ) : null}
    </div>
  );
}

function Total({ label, value, strong = false }: { label: string; value: number; strong?: boolean }) {
  return (
    <div className={cx("flex justify-between gap-4", strong && "border-t pt-1 text-base font-semibold")}>
      <dt className={strong ? undefined : "text-muted-foreground"}>{label}</dt>
      <dd className="tabular-nums">{money(value)}</dd>
    </div>
  );
}

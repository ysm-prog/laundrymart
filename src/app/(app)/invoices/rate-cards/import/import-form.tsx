"use client";

import { useMemo, useState } from "react";
import { Card, Notice } from "@/components/ui";
import { SubmitButton } from "@/components/form";
import { counted } from "@/lib/format";
import { MAX_IMPORT_BYTES, parseCsv, planRateCardImport } from "@/lib/domain/rate-card-import";

/**
 * The spreadsheet import's dry run (requirement 2.11): the file is read in the
 * browser and planned with the very rule the server applies, so the person sees
 * exactly which cards are created or updated, how many prices change, which
 * codes are unknown and what is wrong — before anything is written. The server
 * then re-plans from the raw text, so this preview is a convenience, never the
 * authority.
 */
export function RateCardImportForm({
  items, cards, action,
}: {
  items: ReadonlyArray<{ id: string; item_code: string | null }>;
  cards: ReadonlyArray<{ id: string; name: string }>;
  action: (formData: FormData) => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");
  const [readError, setReadError] = useState("");

  const plan = useMemo(
    () => (text ? planRateCardImport(parseCsv(text), { items, cards }) : null),
    [text, items, cards],
  );

  async function choose(file: File | undefined) {
    setReadError("");
    setText("");
    setFileName(file?.name ?? "");
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) { setReadError("That file is too large for one import. Split it."); return; }
    if (!/\.csv$/i.test(file.name)) {
      setReadError("Save the spreadsheet as CSV (File › Save As › CSV) and choose that file.");
      return;
    }
    setText(await file.text());
  }

  const creates = plan?.cards.filter((card) => !card.existingId) ?? [];
  const updates = plan?.cards.filter((card) => card.existingId) ?? [];

  return (
    <Card title="Choose the file">
      <form action={action} className="space-y-4">
        <input type="hidden" name="csv" value={text} />
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium">CSV file</span>
          <input type="file" accept=".csv,text/csv"
                 onChange={(event) => void choose(event.target.files?.[0])}
                 className="block min-h-11 w-full text-sm file:mr-3 file:min-h-10 file:rounded-lg
                            file:border file:border-strong file:bg-surface file:px-3 file:text-sm" />
        </label>

        {readError ? <Notice tone="danger">{readError}</Notice> : null}

        {plan ? (
          <div className="space-y-3" aria-live="polite">
            <p className="text-sm">
              <strong>{fileName}</strong>: {counted(plan.cellCount, "price")} for{" "}
              {counted(plan.cards.length, "rate card")} — {creates.length} new, {updates.length} updated.
            </p>
            {creates.length > 0 ? (
              <p className="text-sm text-muted-foreground">New: {creates.map((card) => card.name).join(", ")}</p>
            ) : null}
            {updates.length > 0 ? (
              <p className="text-sm text-muted-foreground">Updated: {updates.map((card) => card.name).join(", ")}</p>
            ) : null}
            {plan.unknownCodes.length > 0 ? (
              <Notice tone="warning" title={`${counted(plan.unknownCodes.length, "item code")} not in your item list — skipped`}>
                {plan.unknownCodes.slice(0, 30).join(", ")}{plan.unknownCodes.length > 30 ? "…" : ""}
              </Notice>
            ) : null}
            {plan.errors.length > 0 ? (
              <Notice tone="danger" title="Fix these in the file, then choose it again">
                <ul className="list-disc space-y-1 pl-5">
                  {plan.errors.slice(0, 20).map((error) => <li key={error}>{error}</li>)}
                </ul>
                {plan.errors.length > 20 ? <p className="mt-1">…and {plan.errors.length - 20} more.</p> : null}
              </Notice>
            ) : null}
          </div>
        ) : null}

        <SubmitButton size="md" pendingLabel="Importing…"
                      disabled={!plan || plan.errors.length > 0 || plan.cellCount === 0}>
          Import
        </SubmitButton>
      </form>
    </Card>
  );
}

"use client";

import { useCallback, useState } from "react";
import { Trash2 } from "lucide-react";
import { Button, IconButton, Notice } from "@/components/ui";
import { SubmitButton } from "@/components/form";
import { Overlay } from "@/components/overlay";

/**
 * Delete a rate card, behind a pop-up (the client's request, 2026-12-22).
 *
 * `blocked` is the reason it cannot go, from `rateCardDeleteBlock`. The bin still
 * opens then, and says why and what to do instead, rather than sitting greyed out
 * with no explanation. The database refuses it too (0072).
 */
export function DeleteRateCardButton({ id, name, blocked, action, returnTo, label = false }: {
  id: string;
  name: string;
  blocked: string | null;
  action: (formData: FormData) => void | Promise<void>;
  returnTo?: string;
  /** A worded button, for the card's own page. Omitted is the bin icon. */
  label?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      {label ? (
        <button type="button" onClick={() => setOpen(true)}
                className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-danger/40 px-4 text-sm
                           font-medium text-danger shadow-xs transition hover:bg-danger/8">
          <Trash2 className="size-4" aria-hidden /> Delete rate card
        </button>
      ) : (
        <IconButton label={`Delete ${name}`} variant="dangerGhost" onClick={() => setOpen(true)}>
          <Trash2 className="size-4" aria-hidden />
        </IconButton>
      )}
      <Overlay open={open} onClose={close} size="sm"
               title={blocked ? "This rate card can’t be deleted" : `Delete “${name}”?`}>
        <div className="text-left">
          {blocked ? <Notice tone="warning" title={name}>{blocked}</Notice> : (
            <p className="text-sm">
              The card and its prices are removed for good. This can’t be undone. Invoices and past
              jobs are not affected.
            </p>
          )}
          <div className="mt-5 flex flex-wrap justify-end gap-3">
            <Button type="button" variant="secondary" onClick={close}>{blocked ? "Close" : "Cancel"}</Button>
            {blocked ? null : (
              // Closing inside the action keeps the pop-up up while it runs and
              // takes it away with the result, so a refusal is not left under it.
              <form action={(formData) => { setOpen(false); return action(formData); }}>
                <input type="hidden" name="id" value={id} />
                {returnTo ? <input type="hidden" name="return_to" value={returnTo} /> : null}
                <SubmitButton variant="danger" pendingLabel="Deleting…">Delete</SubmitButton>
              </form>
            )}
          </div>
        </div>
      </Overlay>
    </>
  );
}

"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { CircleCheck, CircleX, X } from "lucide-react";
import { cx } from "./ui";
import type { Flash } from "@/lib/actions";

/** How long each tone stays up. Only success is shorter: everything else has to be read. */
export const TOAST_VISIBLE_MS: Record<Flash["tone"], number> = { success: 3000, error: 5000 };
/** Matches `duration-300` on the card. */
const FADE_MS = 300;

/**
 * The toast half of the flash convention: the server (`(app)/template.tsx`)
 * reads the one-shot cookie and passes it down; this component shows it and
 * deletes the cookie so it is never replayed.
 *
 * **It closes itself: success after 3 seconds, anything else after 5** (the
 * client's request, 2026-12-22, reversing 2026-08-24's "nothing dismisses
 * itself"). The countdown waits while the pointer or keyboard focus is on the
 * card, so a long message can still be read and its link still pressed. The
 * close button stays, and both ways out use the same fade.
 *
 * Visually it is a soft card floated over the page with a status icon, matching
 * the `Notice` grammar used inline. The icon matters: it carries success and
 * failure without relying on the green and the red alone.
 */
export function FlashToast({ flash }: { flash: Flash | null }) {
  const [current, setCurrent] = useState(flash);
  const [leaving, setLeaving] = useState(false);
  const [held, setHeld] = useState(false);
  // A fresh server render hands over a fresh object; adopt it during render so
  // the toast and the navigation that caused it land in the same paint.
  const [adopted, setAdopted] = useState(flash);
  if (flash !== adopted) {
    setAdopted(flash);
    if (flash) {
      setCurrent(flash);
      setLeaving(false);
      setHeld(false);
    }
  }

  useEffect(() => {
    if (!current) return;
    // One-shot: consumed the moment it is shown.
    document.cookie = "flash=; Max-Age=0; path=/";
  }, [current]);

  useEffect(() => {
    if (!current || held || leaving) return;
    const timer = setTimeout(() => setLeaving(true), TOAST_VISIBLE_MS[current.tone]);
    return () => clearTimeout(timer);
  }, [current, held, leaving]);

  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setCurrent(null), FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  if (!current) return null;
  const isError = current.tone === "error";

  return (
    // Top-right, under the 4rem header — never bottom-right (2026-10-12). Down
    // there it sat over the sticky `FormActions` and the action column, so a
    // press meant for Issue invoice or Issue credit note landed on the toast.
    // The header is the one strip that holds no primary action.
    <div className="pointer-events-none fixed inset-x-3 top-[4.5rem] z-40 flex justify-center
                    sm:inset-x-auto sm:right-5 sm:justify-end">
      <div
        role={isError ? "alert" : "status"}
        onPointerEnter={() => setHeld(true)}
        onPointerLeave={() => setHeld(false)}
        onFocus={() => setHeld(true)}
        onBlur={() => setHeld(false)}
        className={cx(
          "transition-opacity duration-300", leaving && "pointer-events-none opacity-0",
          !leaving && "pointer-events-auto",
          "flex max-w-[22rem] animate-rise items-start gap-3 rounded-xl",
          "border bg-surface py-3 pl-4 pr-3 text-sm shadow-lg",
          isError ? "border-danger/30" : "border-success/30",
        )}
      >
        {isError
          ? <CircleX className="mt-0.5 size-[1.15rem] shrink-0 text-danger" aria-hidden />
          : <CircleCheck className="mt-0.5 size-[1.15rem] shrink-0 text-success" aria-hidden />}
        <div className="min-w-0 flex-1">
          <p className="font-medium">{current.message}</p>
          {current.link ? (
            // The one-click fix: a prerequisite failure names the screen that
            // resolves it.
            <Link href={current.link.href} onClick={() => setCurrent(null)}
                  className="mt-1 inline-flex items-center gap-1 text-sm font-semibold text-primary
                             underline underline-offset-2">
              {current.link.label} →
            </Link>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setLeaving(true)}
          aria-label="Close this message"
          className="-mr-1 flex size-11 shrink-0 items-center justify-center rounded-lg
                     text-muted-foreground transition hover:bg-surface-muted hover:text-foreground"
        >
          <X className="size-5" aria-hidden />
        </button>
      </div>
    </div>
  );
}

"use client";

import { useSyncExternalStore, type ReactNode } from "react";

/**
 * Whether the line editor holds changes nobody has saved.
 *
 * Shared because the buttons that would lose or ignore them live in other cards
 * on the page: Issue would freeze the invoice at the old amounts, and adding a
 * line or taking a job off reloads it.
 */
let unsaved = false;
const listeners = new Set<() => void>();

export function setUnsavedLines(next: boolean) {
  if (next === unsaved) return;
  unsaved = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** Switches its controls off, and says why, while there are unsaved line changes. */
export function HoldWhileUnsaved({ children, note }: { children: ReactNode; note?: string }) {
  const held = useSyncExternalStore(subscribe, () => unsaved, () => false);
  return (
    <>
      <fieldset disabled={held} className="contents">{children}</fieldset>
      {held && note ? <p role="status" className="text-sm text-warning print:hidden">{note}</p> : null}
    </>
  );
}

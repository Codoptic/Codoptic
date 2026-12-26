'use client';

import { useSyncExternalStore } from 'react';

// Which kinds of saving have failed on this device and not succeeded since. A component can show a "not saved" notice from this.
const NONE: readonly string[] = [];
let failures: readonly string[] = NONE;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Records that a save of this kind failed (for example the browser storage is full). */
export function reportSaveFailed(kind: string): void {
  if (failures.includes(kind)) return;
  failures = [...failures, kind];
  emit();
}

/** Clears the failure for this kind once a save of it works again. */
export function reportSaveOk(kind: string): void {
  if (!failures.includes(kind)) return;
  failures = failures.filter((item) => item !== kind);
  emit();
}

export function getSaveFailures(): readonly string[] {
  return failures;
}

export function subscribeSaveFailures(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The failed kinds on this device, updated as they change. Empty when everything is saved. */
export function useSaveFailures(): readonly string[] {
  return useSyncExternalStore(subscribeSaveFailures, getSaveFailures, () => NONE);
}

/** A short, plain message for the "not saved" notice, or null when nothing has failed. */
export function saveFailureMessage(kinds: readonly string[]): string | null {
  // The browser database is the copy that counts. A full quick store alone loses nothing.
  if (!kinds.includes('catalog')) return null;
  return 'Your latest changes are not saved on this device. Export the diagram to keep a copy, then free up some space.';
}

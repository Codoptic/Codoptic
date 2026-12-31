const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

/**
 * The control Tab (or Shift and Tab) moves to inside a sheet. The last control goes on to the first, the first back to the last, and a
 * focus that has left the sheet comes back in. Null when the sheet has no control.
 */
export function nextInTrap(controls: readonly HTMLElement[], active: Element | null, backwards: boolean): HTMLElement | null {
  if (controls.length === 0) return null;
  const index = active ? controls.indexOf(active as HTMLElement) : -1;
  if (index < 0) return backwards ? (controls[controls.length - 1] ?? null) : (controls[0] ?? null);
  if (backwards) return controls[index === 0 ? controls.length - 1 : index - 1] ?? null;
  return controls[index === controls.length - 1 ? 0 : index + 1] ?? null;
}

/** Keeps Tab inside the open sheet. The browser's own modal does not wrap focus, so the page does it. */
export function trapTab(event: KeyboardEvent, sheet: HTMLElement | null = document.querySelector<HTMLElement>('dialog[open]')): void {
  if (event.key !== 'Tab' || !sheet) return;
  const controls = Array.from(sheet.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el.getClientRects().length > 0);
  const next = nextInTrap(controls, document.activeElement, event.shiftKey);
  if (!next) return;
  event.preventDefault();
  next.focus();
}

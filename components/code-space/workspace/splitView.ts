/**
 * Split view: two conversations side by side on the desktop. Pure state, so the rules can be tested without the
 * workspace. The conversation on screen (activeSessionId) always follows the slot that is active here.
 */

export type SplitSlot = 'a' | 'b';

export interface SplitState {
  /** The conversation in each slot. `b` is null while the split has one conversation left. */
  slots: { a: string | null; b: string | null };
  /** Share of the width the left slot takes, 0 to 1. Clamped to the minimum pane width when laid out. */
  ratio: number;
  /** The slot the person last clicked or typed in. */
  active: SplitSlot;
}

/** The narrowest a conversation pane is still useful. Two of them plus the divider must fit the conversation area. */
export const MIN_PANE_PX = 380;
export const DIVIDER_PX = 8;
/** The conversation area has to be at least this wide for both panes. */
export const SPLIT_MIN_WIDTH_PX = MIN_PANE_PX * 2 + DIVIDER_PX;
export const SPLIT_KEY_STEP = 0.02;
/** The drag type for a conversation row dragged onto the conversation area. */
export const SESSION_DRAG_TYPE = 'application/x-codoptic-session';
export const SPLIT_STORAGE_KEY = 'codoptic:code-space:split:v1';

export const isSplit = (split: SplitState | null): split is SplitState & { slots: { a: string; b: string } } =>
  !!split && !!split.slots.a && !!split.slots.b;

/** The slot that holds this conversation, or null when it is not in the split. */
export function slotOf(split: SplitState | null, sessionId: string | null | undefined): SplitSlot | null {
  if (!split || !sessionId) return null;
  if (split.slots.a === sessionId) return 'a';
  if (split.slots.b === sessionId) return 'b';
  return null;
}

/** The conversation in the active slot, or null. */
export function activeSessionIdOf(split: SplitState | null): string | null {
  return split ? split.slots[split.active] : null;
}

/** The conversation in the slot that is not active, when the split has both. */
export function otherSessionIdOf(split: SplitState | null): string | null {
  if (!split) return null;
  return split.slots[split.active === 'a' ? 'b' : 'a'];
}

/**
 * Opens a conversation beside the one in view. A conversation already in the split is focused, never shown twice.
 * With no split yet, the current conversation stays put and the new one goes to the right. With a full split, the
 * new conversation takes the pane that is not active, so the one being worked in stays where it is.
 */
export function openBeside(split: SplitState | null, sessionId: string, currentSessionId: string | null): SplitState {
  const existing = slotOf(split, sessionId);
  if (split && existing) return { ...split, active: existing };
  if (!split) {
    if (!currentSessionId) return { slots: { a: sessionId, b: null }, ratio: 0.5, active: 'a' };
    if (currentSessionId === sessionId) return { slots: { a: sessionId, b: null }, ratio: 0.5, active: 'a' };
    return { slots: { a: currentSessionId, b: sessionId }, ratio: 0.5, active: 'b' };
  }
  if (!split.slots.a && !split.slots.b) return { ...split, slots: { a: sessionId, b: null }, active: 'a' };
  if (!split.slots.a) return { ...split, slots: { ...split.slots, a: sessionId }, active: 'a' };
  if (!split.slots.b) return { ...split, slots: { ...split.slots, b: sessionId }, active: 'b' };
  const target: SplitSlot = split.active === 'a' ? 'b' : 'a';
  return { ...split, slots: { ...split.slots, [target]: sessionId }, active: target };
}

export type DropSide = 'left' | 'right';

/** Which half of the conversation area a pointer is over. */
export function sideFor(x: number, width: number): DropSide {
  return x < width / 2 ? 'left' : 'right';
}

/**
 * Opens a conversation dropped on one side. Right is the same as openBeside. Left puts it in the left pane and moves the
 * conversation in view to the right, so the drop lands where it was aimed.
 */
export function openBesideOn(split: SplitState | null, sessionId: string, currentSessionId: string | null, side: DropSide): SplitState {
  const next = openBeside(split, sessionId, currentSessionId);
  if (side === 'right' || next.slots.a === sessionId || !next.slots.b) return next;
  if (next.slots.b !== sessionId) return next;
  return { ...next, slots: { a: next.slots.b, b: next.slots.a }, active: 'a' };
}

/** Makes a slot the active one. A slot with no conversation is ignored. */
export function activate(split: SplitState | null, slot: SplitSlot): SplitState | null {
  if (!split || !split.slots[slot]) return split;
  return split.active === slot ? split : { ...split, active: slot };
}

/**
 * Closes one pane. The other stays exactly as it was: same slot, same conversation. Closing the active pane makes the
 * remaining one active. Closing the last one ends the split.
 */
export function closePane(split: SplitState | null, slot: SplitSlot): SplitState | null {
  if (!split) return null;
  const slots = { ...split.slots, [slot]: null };
  if (!slots.a && !slots.b) return null;
  const other: SplitSlot = slot === 'a' ? 'b' : 'a';
  const active: SplitSlot = slots[split.active] ? split.active : other;
  return { ...split, slots, active };
}

/** The smallest share one pane can take, so that it keeps its minimum width. `containerPx` is the whole width, divider included. */
export function minRatio(containerPx: number): number {
  const usable = containerPx - DIVIDER_PX;
  return usable >= MIN_PANE_PX * 2 ? MIN_PANE_PX / usable : 0.5;
}

/** Keeps the ratio inside the range where both panes keep their minimum width. A container too narrow for two gives 0.5. */
export function clampRatio(ratio: number, containerPx: number): number {
  if (!Number.isFinite(ratio) || containerPx < SPLIT_MIN_WIDTH_PX) return 0.5;
  const min = minRatio(containerPx);
  return Math.min(1 - min, Math.max(min, ratio));
}

/** The arrow, Home and End keys move the divider. Returns null for keys this does not handle. */
export function ratioForKey(ratio: number, key: string, containerPx: number): number | null {
  const min = minRatio(containerPx);
  switch (key) {
    case 'ArrowLeft':
      return clampRatio(ratio - SPLIT_KEY_STEP, containerPx);
    case 'ArrowRight':
      return clampRatio(ratio + SPLIT_KEY_STEP, containerPx);
    case 'Home':
      return min;
    case 'End':
      return 1 - min;
    default:
      return null;
  }
}

/** Removes conversations that no longer exist or are archived. A pane that goes closes with no message. */
export function reconcileSplit(split: SplitState | null, live: ReadonlySet<string>): SplitState | null {
  if (!split) return null;
  const slots = {
    a: split.slots.a && live.has(split.slots.a) ? split.slots.a : null,
    b: split.slots.b && live.has(split.slots.b) ? split.slots.b : null,
  };
  if (slots.a === split.slots.a && slots.b === split.slots.b) return split;
  if (!slots.a && !slots.b) return null;
  const active: SplitSlot = slots[split.active] ? split.active : slots.a ? 'a' : 'b';
  return { ...split, slots, active };
}

/**
 * Brings the split in line with the conversation on screen and the live conversations. Used after every change to either.
 * - A conversation that was deleted or archived closes its pane; the other one becomes the one on screen.
 * - A conversation already in a pane is focused, never shown twice.
 * - A conversation chosen elsewhere (the list, a link, a new one) takes the place of the active pane.
 */
export function followScreen(
  split: SplitState | null,
  activeSessionId: string | null,
  live: ReadonlySet<string>,
): { split: SplitState | null; activeSessionId: string | null } {
  const kept = reconcileSplit(split, live);
  if (!kept) return { split: kept, activeSessionId };
  const slot = slotOf(kept, activeSessionId);
  if (slot) return { split: activate(kept, slot), activeSessionId };
  if (activeSessionId && live.has(activeSessionId)) {
    return { split: { ...kept, slots: { ...kept.slots, [kept.active]: activeSessionId } }, activeSessionId };
  }
  return { split: kept, activeSessionId: activeSessionIdOf(kept) };
}

/** Whether the split is shown as two panes. Otherwise the active pane is shown alone, with a way to switch. */
export function fitsTwo(containerPx: number): boolean {
  return containerPx >= SPLIT_MIN_WIDTH_PX;
}

/** Saves the split only when both panes are there. A single conversation is restored from the normal preferences. */
export function serializeSplit(split: SplitState | null): string | null {
  if (!isSplit(split)) return null;
  return JSON.stringify({ a: split.slots.a, b: split.slots.b, ratio: split.ratio, active: split.active });
}

/** Reads a saved split. Anything malformed gives null, never an error. */
export function parseSplit(raw: string | null | undefined): SplitState | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<{ a: unknown; b: unknown; ratio: unknown; active: unknown }>;
    if (typeof value.a !== 'string' || typeof value.b !== 'string' || value.a === value.b) return null;
    const ratio = typeof value.ratio === 'number' && Number.isFinite(value.ratio) ? Math.min(0.9, Math.max(0.1, value.ratio)) : 0.5;
    const active: SplitSlot = value.active === 'a' || value.active === 'b' ? value.active : 'b';
    return { slots: { a: value.a, b: value.b }, ratio, active };
  } catch {
    return null;
  }
}

export function readSplit(): SplitState | null {
  if (typeof window === 'undefined') return null;
  try {
    return parseSplit(window.localStorage.getItem(SPLIT_STORAGE_KEY));
  } catch {
    return null;
  }
}

export function writeSplit(split: SplitState | null): void {
  if (typeof window === 'undefined') return;
  try {
    const raw = serializeSplit(split);
    if (raw) window.localStorage.setItem(SPLIT_STORAGE_KEY, raw);
    else window.localStorage.removeItem(SPLIT_STORAGE_KEY);
  } catch {
    // Storage can be full or blocked. The split still works for this page, it is just not remembered.
  }
}

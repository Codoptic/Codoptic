/**
 * Links and states made by hand: a press that goes to a screen, goes back, shows, hides or switches an element, or sets a
 * named state; and the state an element shows under. Pure: the panel writes what these return through the same `props` op
 * the agent uses, so undo works the same for both. Links to web addresses are not made here: they stay refused.
 */
import type { Board, Design, DesignElement, Interaction } from '../types';
import { layerName } from './layers';

export type ActionChoice = 'go' | 'back' | 'show' | 'hide' | 'toggle' | 'set';

export const ACTION_CHOICES: Array<{ value: ActionChoice; label: string }> = [
  { value: 'go', label: 'Go to a screen' },
  { value: 'back', label: 'Go back' },
  { value: 'show', label: 'Show an element' },
  { value: 'hide', label: 'Hide an element' },
  { value: 'toggle', label: 'Show or hide an element' },
  { value: 'set', label: 'Set a state' },
];

/** A state or element name: letters, digits, dash and underscore, starting with a letter. */
const NAME = /^[A-Za-z][A-Za-z0-9_-]{0,39}$/;
const VALUE_MAX = 60;

/** What the panel holds while a new press is being made. */
export interface Draft {
  action: ActionChoice;
  board: string;
  element: string;
  state: string;
  value: string;
}

export const EMPTY_DRAFT: Draft = { action: 'go', board: '', element: '', state: '', value: '' };

export interface Choice { value: string; label: string }

/** Screens the press can go to. */
export function boardChoices(design: Design): Choice[] {
  return design.boards.map((b, i) => ({ value: b.id, label: b.name || `Screen ${i + 1}` }));
}

/** Elements on a board that a press can show, hide or switch: everything named or with words, except the element itself. */
export function elementChoices(board: Board, selfId: string): Choice[] {
  const out: Choice[] = [];
  const walk = (el: DesignElement) => {
    if (el.id !== selfId && el.id !== board.root.id) out.push({ value: el.id, label: layerName(el) });
    for (const child of el.children) if ('tag' in child) walk(child);
  };
  walk(board.root);
  return out;
}

/** The plain words for one press, such as "Go to Menu" or "Set tab to prices". Names stand in for ids where they can. */
export function describe(i: Interaction, design: Design, board: Board): string {
  const screen = (id: string) => design.boards.find((b) => b.id === id)?.name ?? 'a screen that is gone';
  const element = (id: string) => {
    const el = findIn(board.root, id);
    return el ? layerName(el) : 'an element that is gone';
  };
  if (i.do === 'go') return `Go to ${screen(i.board)}`;
  if (i.do === 'back') return 'Go back';
  if (i.do === 'show') return `Show ${element(i.element)}`;
  if (i.do === 'hide') return `Hide ${element(i.element)}`;
  if (i.do === 'toggle') return `Show or hide ${element(i.element)}`;
  if (i.do === 'set') return `Set ${i.state} to ${i.value}`;
  return 'Open a link';
}

/** The press a draft makes, or the plain reason it cannot be made yet. */
export function fromDraft(draft: Draft, design: Design, board: Board, selfId: string): { ok: true; interaction: Interaction } | { ok: false; reason: string } {
  if (draft.action === 'go') {
    if (!draft.board || !design.boards.some((b) => b.id === draft.board)) return { ok: false, reason: 'Choose the screen to go to.' };
    return { ok: true, interaction: { on: 'press', do: 'go', board: draft.board } };
  }
  if (draft.action === 'back') return { ok: true, interaction: { on: 'press', do: 'back' } };
  if (draft.action === 'set') {
    if (!NAME.test(draft.state.trim())) return { ok: false, reason: 'Name the state with letters and numbers, such as tab.' };
    const value = draft.value.trim();
    if (!value || value.length > VALUE_MAX) return { ok: false, reason: `Type the value the state takes, up to ${VALUE_MAX} characters.` };
    return { ok: true, interaction: { on: 'press', do: 'set', state: draft.state.trim(), value } };
  }
  if (!draft.element || draft.element === selfId || !elementChoices(board, selfId).some((c) => c.value === draft.element)) {
    return { ok: false, reason: 'Choose the element on this screen.' };
  }
  return { ok: true, interaction: { on: 'press', do: draft.action, element: draft.element } };
}

/** Every press on the element after one is added. */
export function added(list: Interaction[] | undefined, next: Interaction): Interaction[] {
  return [...(list ?? []), next];
}

/** Every press after the one at `index` is taken away. An empty list is no list, so undo gives the element back as it was. */
export function removed(list: Interaction[] | undefined, index: number): Interaction[] | undefined {
  const next = (list ?? []).filter((_, i) => i !== index);
  return next.length ? next : undefined;
}

/** A name the element shows under, such as "tab = prices". Empty when it always shows. */
export function whenOf(el: DesignElement): { state: string; is: string } | null {
  return el.when ? { state: el.when.state, is: el.when.is } : null;
}

/** The "show only when" value: null when both are empty (the element then always shows), or the reason it cannot be kept. */
export function whenFrom(state: string, is: string): { ok: true; when: { state: string; is: string } | null } | { ok: false; reason: string } {
  const s = state.trim();
  const v = is.trim();
  if (!s && !v) return { ok: true, when: null };
  if (!NAME.test(s)) return { ok: false, reason: 'Name the state with letters and numbers, such as tab.' };
  if (!v || v.length > VALUE_MAX) return { ok: false, reason: `Type the value it shows for, up to ${VALUE_MAX} characters.` };
  return { ok: true, when: { state: s, is: v } };
}

function findIn(root: DesignElement, id: string): DesignElement | null {
  if (root.id === id) return root;
  for (const child of root.children) {
    if (!('tag' in child)) continue;
    const found = findIn(child, id);
    if (found) return found;
  }
  return null;
}

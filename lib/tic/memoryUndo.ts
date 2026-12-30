/**
 * Undo for Tic's memory. After a memory is saved, edited or forgotten, the person has UNDO_MS to take that change back. One
 * offer per Tic, kept on this Mac only. The undo is checked again at the moment it is pressed: a memory changed since is left
 * as it is, so an undo never overwrites a later change.
 */
import { randomBytes } from 'node:crypto';
import { shared } from './shared';
import { updateState } from './store';
import { isLearnedForgotten, restoreLearned, type LearnedUndo } from './learn';
import { MEMORY_MAX, type MemoryItem, type Replacement } from './types';

/** How long the person may take a change back. */
export const UNDO_MS = 10_000;

export type MemoryUndo =
  | { kind: 'added'; id: string; text: string }
  | { kind: 'edited'; id: string; text: string; before: MemoryItem }
  /** A learned fact forgotten from its line: the line and its dismissal come back with the memory. */
  | { kind: 'forgotten'; item: MemoryItem; learned?: LearnedUndo }
  /** A newer learned fact took the place of an older one: the older comes back, the newer goes. */
  | ({ kind: 'replaced' } & Replacement);

interface Offer {
  token: string;
  expires: number;
  label: string;
  undo: MemoryUndo;
}

const offers = shared('memoryUndo.offers', () => new Map<string, Offer>());
const LABEL_MAX = 80;

/** Offers an undo for the latest change to one Tic's memory. A newer change replaces an older offer. */
export function offerUndo(ticId: string, undo: MemoryUndo, label: string): void {
  offers.set(ticId, { token: randomBytes(16).toString('hex'), expires: Date.now() + UNDO_MS, label: label.slice(0, LABEL_MAX), undo });
}

/** The offer still open for this Tic, with the time left in milliseconds. Null once it has lapsed. */
export function currentUndo(ticId: string): { token: string; label: string; expiresIn: number } | null {
  const offer = offers.get(ticId);
  if (!offer) return null;
  const expiresIn = offer.expires - Date.now();
  if (expiresIn <= 0) return null;
  return { token: offer.token, label: offer.label, expiresIn };
}

const same = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ').trim();

/** Offers the undo for a learned fact that replaced an older one. */
export function offerReplaced(ticId: string, change: Replacement): void {
  offerUndo(ticId, { kind: 'replaced', ...change }, `Replaced “${change.oldText}” with “${change.newText}”`);
}

/** Takes back the change the token was offered for, if it is still open and the memory is as that change left it. */
export async function undoMemory(ticId: string, token: string): Promise<{ ok: true } | { ok: false; why: string }> {
  const offer = offers.get(ticId);
  if (!offer || offer.token !== token) return { ok: false, why: 'That can no longer be undone.' };
  // One use only, whatever the outcome.
  offers.delete(ticId);
  if (Date.now() > offer.expires) return { ok: false, why: 'Too late to undo. It stays as it is.' };
  const undo = offer.undo;
  if (undo.kind === 'forgotten' && undo.learned && !(await isLearnedForgotten(ticId, undo.learned.factId))) {
    return { ok: false, why: 'It was kept or changed since, so it stays as it is.' };
  }
  const result = await updateState<{ ok: true } | { ok: false; why: string }>(ticId, (state) => {
    if (undo.kind === 'replaced') {
      const old = state.memory.find((entry) => entry.id === undo.oldId);
      const fresh = state.memory.find((entry) => entry.id === undo.newId);
      if (!old || !fresh || old.replacedBy !== undo.newId || old.text !== undo.oldText || fresh.text !== undo.newText) return { ok: false, why: 'It changed since, so it stays as it is.' };
      delete old.replacedBy;
      state.memory = state.memory.filter((entry) => entry.id !== undo.newId);
      return { ok: true };
    }
    if (undo.kind === 'forgotten') {
      if (state.memory.some((item) => item.id === undo.item.id)) return { ok: false, why: 'It is back already.' };
      if (state.memory.some((item) => same(item.text) === same(undo.item.text))) return { ok: false, why: 'Tic has remembered it again, so it stays as it is.' };
      if (state.memory.length >= MEMORY_MAX) return { ok: false, why: `Memory is full (${MEMORY_MAX} items), so it cannot come back.` };
      state.memory.push({ ...undo.item });
      return { ok: true };
    }
    const item = state.memory.find((entry) => entry.id === undo.id);
    if (!item) return { ok: false, why: 'It is gone already.' };
    if (item.text !== undo.text) return { ok: false, why: 'It changed since, so it stays as it is.' };
    if (undo.kind === 'added') state.memory = state.memory.filter((entry) => entry.id !== undo.id);
    else {
      item.text = undo.before.text;
      item.origin = undo.before.origin;
    }
    return { ok: true };
  });
  if (result.ok && undo.kind === 'forgotten' && undo.learned) await restoreLearned(ticId, undo.learned);
  return result;
}

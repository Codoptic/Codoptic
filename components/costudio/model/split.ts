import type { Plan } from '@/lib/costudio/timeline';
import type { Shot } from '@/lib/costudio/types';

/** The shortest piece a split may leave on either side, in seconds. Matches the engine's shot minimum. */
export const SPLIT_MIN_SECONDS = 1;

export type SplitChoice = { ok: true; shotId: string; at: number } | { ok: false; reason: string };

const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Where a split at the playhead would cut, as the screen sees it: the shot under the playhead, at the playhead's time inside it.
 * Says why there is no split, in words a person can act on. The engine still has the final word (it refuses a split that
 * would move a later shot or line), and its refusal is shown when it happens.
 */
export function splitAtPlayhead(shots: Shot[], plan: Plan, playhead: number): SplitChoice {
  if (shots.length === 0) return { ok: false, reason: 'Add a shot first, then split it.' };
  const index = plan.placed.findIndex((p) => playhead >= p.start && playhead < p.start + p.seconds);
  if (index < 0) return { ok: false, reason: 'Move the playhead onto a shot to split it.' };
  const placed = plan.placed[index]!;
  const at = round1(playhead - placed.start);
  if (at < SPLIT_MIN_SECONDS) return { ok: false, reason: `Move the playhead at least ${SPLIT_MIN_SECONDS} s into the shot to split it.` };
  if (placed.seconds - at < SPLIT_MIN_SECONDS) return { ok: false, reason: `Move the playhead at least ${SPLIT_MIN_SECONDS} s before the end of the shot to split it.` };
  return { ok: true, shotId: shots[index]!.id, at };
}

/** The moment under the playhead as a start picture: the shot it is in, and the time inside that shot. */
export function momentAtPlayhead(shots: Shot[], plan: Plan, playhead: number): SplitChoice {
  if (shots.length === 0) return { ok: false, reason: 'Add a shot first.' };
  const index = plan.placed.findIndex((p) => playhead >= p.start && playhead < p.start + p.seconds);
  if (index < 0) return { ok: false, reason: 'Move the playhead onto a shot to use its picture.' };
  return { ok: true, shotId: shots[index]!.id, at: round1(playhead - plan.placed[index]!.start) };
}

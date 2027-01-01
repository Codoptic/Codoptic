import { LIMITS } from '@/lib/costudio/types';
import type { Shot } from '@/lib/costudio/types';

/** Seconds a trim moves by from the keyboard. */
export const TRIM_STEP = 0.1;
/** Seconds a trim button moves by on the phone. */
export const TRIM_BUTTON_STEP = 0.5;

const round1 = (n: number) => Math.round(n * 10) / 10;

/** The length a shot's line needs: the spoken length (and a breath) when the voice has made it, the estimate before that. */
export interface LineNeed {
  seconds: number;
  spoken: boolean;
}

/**
 * The shortest a shot may be trimmed to: the length its line needs (the spoken line and a breath), or the shot minimum. A shot
 * with no line, or whose line a split carries into the next shot, has only the shot minimum.
 */
export function trimFloor(shot: Shot, lineSeconds: number | null): number {
  if (lineSeconds === null || shot.carry !== undefined) return LIMITS.shotSeconds.min;
  return Math.max(LIMITS.shotSeconds.min, round1(lineSeconds));
}

/** The words for a length that a line stops at: the real length when the voice has made it, "about" when it is an estimate. */
export function needWords(seconds: number, spoken: boolean): string {
  return spoken ? `The voice needs ${round1(seconds)} s` : `The voice will need about ${Math.round(seconds)} s`;
}

/**
 * Moves a shot's end by a step, and stops where the line needs the time. Returns the length it stops at and, when the
 * line stopped it, the words to show: the handle never lengthens a line silently and never cuts it.
 */
export function stepTrim(seconds: number, delta: number, floor: number, spoken = false): { seconds: number; note: string | null } {
  const wanted = round1(seconds + delta);
  const length = Math.min(LIMITS.shotSeconds.max, Math.max(floor, wanted));
  if (delta < 0 && wanted < floor) return { seconds: round1(floor), note: needWords(floor, spoken) };
  return { seconds: round1(length), note: null };
}

/**
 * Moves a clip's start by a step, the end where it is. The start moves into the clip (`from`, in seconds inside the clip) and
 * the shot gets shorter by the same amount. It stops at the clip's start, at the shot minimum and at the shot maximum.
 * A still has no start of its own: its start handle changes its length, like its end.
 */
export function stepStart(
  shot: { seconds: number; from: number; still: boolean },
  delta: number,
  floor: number,
  spoken = false,
): { from: number; seconds: number; note: string | null } {
  if (shot.still) {
    // A later start takes time off the front, so the length moves the other way.
    const step = stepTrim(shot.seconds, -delta, floor, spoken);
    return { from: 0, seconds: step.seconds, note: step.note };
  }
  const end = round1(shot.from + shot.seconds);
  const earliest = Math.max(0, round1(end - LIMITS.shotSeconds.max));
  const latest = round1(end - floor);
  const wanted = round1(shot.from + delta);
  const from = Math.min(latest, Math.max(earliest, wanted));
  const note = delta > 0 && wanted > latest ? needWords(floor, spoken) : null;
  return { from: round1(from), seconds: round1(end - from), note };
}

/** Where a shot's picture starts in its clip (`from`), and whether the shot is a still (no clip to start into). */
export function trimStateOf(shot: Shot): { from: number; still: boolean; clipSeconds: number | null } {
  const clip = shot.clip ? shot.takes.find((t) => t.id === shot.clip) : undefined;
  if (!clip) return { from: 0, still: true, clipSeconds: null };
  return { from: clip.trimFrom ?? 0, still: false, clipSeconds: clip.seconds ?? null };
}

/**
 * One trim step on a shot's end or start, as the screen shows it: the new in-point and length and the words when a line
 * stopped it. The engine (trim_shot) still checks the result and refuses anything it cannot use.
 */
export function trimMove(shot: Shot, edge: 'start' | 'end', delta: number, need: LineNeed | null): { from: number; seconds: number; note: string | null } {
  const floor = trimFloor(shot, need?.seconds ?? null);
  const spoken = need?.spoken ?? false;
  const state = trimStateOf(shot);
  if (edge === 'start') return stepStart({ seconds: shot.seconds, from: state.from, still: state.still }, delta, floor, spoken);
  const step = stepTrim(shot.seconds, delta, floor, spoken);
  // A clip ends inside its own length: the end cannot run past the clip.
  const room = state.clipSeconds !== null ? round1(state.clipSeconds - state.from) : null;
  if (room !== null && step.seconds > room) return { from: state.from, seconds: Math.max(floor, room), note: step.note };
  return { from: state.from, seconds: step.seconds, note: step.note };
}

/**
 * The change one trim step makes to a shot, or null when the line or the clip leaves it where it is. The screen sends the change
 * to the engine (trim_shot) and shows the note, if any.
 */
export function trimChange(shot: Shot, edge: 'start' | 'end', delta: number, need: LineNeed | null): { change: { from: number; seconds: number } | null; note: string | null } {
  const move = trimMove(shot, edge, delta, need);
  const same = move.from === trimStateOf(shot).from && move.seconds === shot.seconds;
  return { change: same ? null : { from: move.from, seconds: move.seconds }, note: move.note };
}

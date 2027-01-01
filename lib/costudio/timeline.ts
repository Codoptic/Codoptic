/**
 * Where each shot sits in the finished film. Pure: the screen and the renderer both call it, so the length the person sees is the
 * length that is made. A shot is as long as it was asked for, or its spoken line plus a breath, whichever is longer. A crossfade or
 * a fade through black overlaps the shot before it. A cut overlaps nothing: film.ts joins it with concat, so no frame is lost.
 */
import { LIMITS, type Placed, type Project, type Shot } from './types';

export interface SpokenLine {
  /** The length of the spoken line on its own, in seconds. */
  seconds: number;
  /** Each word with its start and end, counted from the start of the line. */
  words: { text: string; start: number; end: number }[];
}
/** Shot id -> its spoken line. A shot with no line has no entry. */
export type Spoken = Record<string, SpokenLine>;

/** The breath kept after a spoken line, so the next word never runs into the cut. */
export const BREATH_SECONDS = 0.4;
/** The longest a crossfade or a fade through black takes. Shorter shots give up half their length to it. */
export const MAX_OVERLAP = 0.5;

export interface Plan {
  placed: Placed[];
  /** The planned length of the whole film in seconds. */
  total: number;
}

export function place(project: Project, spoken: Spoken): Plan {
  const placed: Placed[] = [];
  let previous: { seconds: number } | null = null;
  // When the last spoken line stops, on the film's clock. A line that starts before then waits for it.
  let speechEnd = 0;
  project.shots.forEach((shot: Shot, index: number) => {
    // A split's first half keeps its line only while its own second half follows it. Otherwise the ordinary rule holds.
    const carried = shot.carry !== undefined && project.shots[index + 1]?.id === shot.carry;
    const line = spoken[shot.id];
    const lineSeconds = line?.seconds ?? 0;
    const hasLine = !!line && line.words.length > 0;
    // The overlap does not depend on this shot's length (a shot is at least a second, so half of it is above the cap).
    const overlap = previous === null ? 0 : overlapFor(shot.cut, previous.seconds);
    const lastStart = placed[placed.length - 1]?.start ?? 0;
    const shotStart = previous === null ? 0 : lastStart + previous.seconds - overlap;
    // A line starts with its shot, or when the line before it stops. A split shot's first half keeps its whole line (carry): the
    // shot is not made longer for it, so the line runs on into the next shots and the film keeps its length.
    const speechStart = hasLine ? Math.max(shotStart, speechEnd) : shotStart;
    const base = clamp(shot.seconds, LIMITS.shotSeconds.min, LIMITS.shotSeconds.max);
    const wanted = !hasLine || carried ? base : Math.max(base, speechStart - shotStart + lineSeconds + BREATH_SECONDS);
    const seconds = clamp(wanted, LIMITS.shotSeconds.min, LIMITS.shotSeconds.max);
    if (hasLine) speechEnd = speechStart + lineSeconds;
    const words = (line?.words ?? []).map((w) => ({ text: w.text, start: speechStart + w.start, end: speechStart + w.end }));
    placed.push({ shot: shot.id, start: round(shotStart), seconds: round(seconds), overlap: round(overlap), words: words.map(roundWord), ...(hasLine ? { speech: round(speechStart) } : {}) });
    previous = { seconds };
  });
  // A line that still runs when the film ends is never cut: the last shot is made as long as it needs, and says so.
  const last = placed[placed.length - 1];
  if (last && speechEnd > last.start + last.seconds + 1e-6) {
    last.seconds = round(speechEnd - last.start);
    last.grown = true;
  }
  return { placed, total: last ? round(last.start + last.seconds) : 0 };
}

/** The overlap a shot's own cut makes with the shot before it: half of the shot before, at most MAX_OVERLAP. */
function overlapFor(cut: Shot['cut'], before: number): number {
  if (cut === 'cut') return 0;
  return Math.min(MAX_OVERLAP, before / 2);
}

/**
 * The length of a spoken line before it is made: about 2.6 syllables a word and the words a minute the person chose. The screen
 * uses it until the real voice exists. Never less than a second for a line that has words.
 */
export function estimateSpoken(line: string, rate: number): number {
  const words = line.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 0;
  const seconds = (words.length / Math.max(60, rate)) * 60;
  return Math.max(1, round(seconds));
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value));
}
function round(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}
function roundWord(w: { text: string; start: number; end: number }) {
  return { text: w.text, start: round(w.start), end: round(w.end) };
}

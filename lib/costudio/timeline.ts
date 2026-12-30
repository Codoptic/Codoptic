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
  project.shots.forEach((shot: Shot) => {
    const line = spoken[shot.id];
    const lineSeconds = line?.seconds ?? 0;
    const wanted = line && line.words.length > 0 ? Math.max(shot.seconds, lineSeconds + BREATH_SECONDS) : shot.seconds;
    const seconds = clamp(wanted, LIMITS.shotSeconds.min, LIMITS.shotSeconds.max);
    const overlap = previous === null ? 0 : overlapFor(shot.cut, previous.seconds, seconds);
    const lastStart = placed[placed.length - 1]?.start ?? 0;
    const shotStart = previous === null ? 0 : lastStart + previous.seconds - overlap;
    const words = (line?.words ?? []).map((w) => ({ text: w.text, start: shotStart + w.start, end: shotStart + w.end }));
    placed.push({ shot: shot.id, start: round(shotStart), seconds: round(seconds), overlap: round(overlap), words: words.map(roundWord) });
    previous = { seconds };
  });
  const last = placed[placed.length - 1];
  return { placed, total: last ? round(last.start + last.seconds) : 0 };
}

/** The overlap a shot's own cut makes with the shot before it. */
function overlapFor(cut: Shot['cut'], before: number, after: number): number {
  if (cut === 'cut') return 0;
  return Math.min(MAX_OVERLAP, before / 2, after / 2);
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

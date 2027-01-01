
import type { Placed, Project } from '@/lib/costudio/types';
import { lineVoiceOf } from '@/lib/costudio/lineVoice';

/** The length of the whole film: the end of its last shot. */
export function filmSeconds(placed: Placed[]): number {
  const last = placed[placed.length - 1];
  return last ? last.start + last.seconds : 0;
}

/** Which shot is on at a time in the film, and how far into it. Past the end, it stays on the last frame. */
export function frameAt(placed: Placed[], t: number): { index: number; local: number } {
  if (placed.length === 0) return { index: -1, local: 0 };
  for (let i = placed.length - 1; i >= 0; i--) {
    const p = placed[i]!;
    if (t >= p.start) return { index: i, local: Math.min(t - p.start, p.seconds) };
  }
  return { index: 0, local: 0 };
}

/** The line being heard at a film time: its shot, and how far into the line. */
export interface ActiveLine { shot: string; local: number }

/**
 * The spoken line heard at a film time, on the film's clock, as the export places it (placed[].speech). A line may start in a shot
 * after its own and run past the shot's end, so the shot the clock is in does not decide it. `seconds` gives each shot's line length
 * once it is made; a shot whose line is not made yet is silent. Null when no line is heard.
 */
export function lineAt(placed: Placed[], seconds: (shot: string) => number | undefined, t: number): ActiveLine | null {
  for (const p of placed) {
    if (p.speech === undefined) continue;
    const length = seconds(p.shot);
    if (length === undefined) continue;
    const local = t - p.speech;
    if (local >= 0 && local < length) return { shot: p.shot, local };
  }
  return null;
}

/** One shot's line as the player asks for it: the text and the voice it is said in (the same voice the export uses). */
export interface LineRequest { shot: string; text: string; tag: string }

/** Every shot's line, with the voice the shot has (its own, or the film's). The export speaks each line the same way. */
export function lineRequests(project: Project): LineRequest[] {
  return project.shots.map((s) => ({
    shot: s.id,
    text: project.voice.on ? s.line : '',
    tag: `${lineVoiceOf(s, project.voice.name)}|${project.voice.rate}`,
  }));
}

/** The word being said at a time in a line, or -1 when none is (before, between or after the words). */
export function wordIndexAt(words: { start: number; end: number }[], local: number): number {
  return words.findIndex((w) => local >= w.start && local < w.end);
}

/**
 * The pure parts of the film's composed music bed: where the shots' chords change, whether a bed still fits the film's length, and
 * the bed's bytes for a mood, seed and length. No file, no node module, so the editor's player (components/costudio/player) can make
 * the same bed as the export (bed.ts bedFileFor). The same inputs always give the same bytes.
 */
import { composeScoreAsync, wavBytes } from './score';
import type { Music, MusicMood, Project } from './types';

/** Where each shot starts, for the bed's chord changes to meet. */
export function cutsOf(project: Pick<Project, 'shots'>): number[] {
  const starts: number[] = [];
  let at = 0;
  for (const s of project.shots) {
    starts.push(at);
    at += s.seconds;
  }
  return starts;
}

/** Whether a composed bed must be made again for a film of this length: it fits the film exactly, or it does not. */
export function needsRecompose(made: NonNullable<Music['made']>, total: number): boolean {
  return Math.abs(made.seconds - total) > 0.05;
}

/** Composes the bed for one mood and seed at a length, as WAV bytes, yielding while it works. */
export async function composeBedBytes(input: { mood: MusicMood; seed: number; seconds: number; cuts: number[] }): Promise<Uint8Array> {
  return wavBytes(await composeScoreAsync({ mood: input.mood, seed: input.seed, seconds: input.seconds, cuts: input.cuts }));
}

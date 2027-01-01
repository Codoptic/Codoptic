/**
 * A shot longer than one clip is made in parts: each part starts from the last good frame of the one before, so the shot keeps
 * moving for its whole length. Pure: no file, no model. The estimate uses the time a clip really took on this Mac when it is known,
 * and the plain range (5 to 10 minutes a clip) when it is not.
 */
import { CLIP_FPS, DROP_FRAMES, MAX_FRAMES, framesFor } from './clipLimits';

/** The longest clip the program makes: its frames less the dropped ones, at its frame rate. */
export const MAX_PART_SECONDS = (MAX_FRAMES - DROP_FRAMES) / CLIP_FPS;
/** The most parts one shot is made in. */
export const MAX_PARTS = 12;
/** The plain range for one clip, in minutes, until the person has made one on this Mac. */
export const DEFAULT_CLIP_MINUTES = { low: 5, high: 10 } as const;

export interface PartPlan {
  /** How many clips the shot is made from. */
  count: number;
  /** The seconds each clip covers: equal parts of the shot. */
  seconds: number[];
}

/** The parts a shot needs: as few as possible, each no longer than one clip. */
export function planParts(shotSeconds: number): PartPlan {
  const count = Math.min(MAX_PARTS, Math.max(1, Math.ceil(shotSeconds / MAX_PART_SECONDS - 1e-9)));
  const each = shotSeconds / count;
  return { count, seconds: Array.from({ length: count }, () => each) };
}

/** The frames each part asks the program for. */
export function framesForParts(plan: PartPlan): number[] {
  return plan.seconds.map((s) => framesFor(s));
}

export interface MinutesRange { low: number; high: number }

/**
 * How long `count` clips take, in minutes. `measuredSecondsPerClip` is the time one clip took on this Mac, when one was made; the
 * range is then about 80 to 120 per cent of it. Without one the plain range applies.
 */
export function estimateMinutes(count: number, measuredSecondsPerClip?: number | null): MinutesRange {
  if (measuredSecondsPerClip && measuredSecondsPerClip > 0) {
    const m = measuredSecondsPerClip / 60;
    return { low: Math.max(1, Math.round(count * m * 0.8)), high: Math.max(1, Math.round(count * m * 1.2)) };
  }
  return { low: count * DEFAULT_CLIP_MINUTES.low, high: count * DEFAULT_CLIP_MINUTES.high };
}

/**
 * The time one clip took on this Mac, from the last job that made one: its own measure when it has one. A job from before that was
 * kept counts from when it was asked for, divided by its parts. Null when no clip has finished yet, so the plain range applies.
 */
export function measuredSecondsPerClip(jobs: { kind: string; state: string; at: number; endedAt?: number; parts?: number; clipSeconds?: number }[]): number | null {
  const done = jobs.filter((j) => j.kind === 'clip' && j.state === 'done' && j.endedAt !== undefined && j.endedAt > j.at);
  const last = done.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))[0];
  if (!last) return null;
  return last.clipSeconds ?? (last.endedAt! - last.at) / 1000 / Math.max(1, last.parts ?? 1);
}

export interface MakeChoice {
  parts: number;
  label: string;
  minutes: MinutesRange;
}

/** The choices offered before a clip starts: one clip with a slow move for the rest, or the shot filled with every clip it needs. */
export function makeChoicesFor(shotSeconds: number, measuredSecondsPerClip?: number | null): MakeChoice[] {
  const plan = planParts(shotSeconds);
  const one = { parts: 1, label: 'One clip, then a slow move', minutes: estimateMinutes(1, measuredSecondsPerClip) };
  if (plan.count === 1) return [one];
  return [
    one,
    { parts: plan.count, label: `Fill the shot: ${plan.count} clips`, minutes: estimateMinutes(plan.count, measuredSecondsPerClip) },
  ];
}

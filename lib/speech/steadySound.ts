/**
 * Tells a steady tone or hum from speech, from the loudness the microphone meter already reads. Pure: no browser objects.
 * Speech rises and falls between syllables and pauses; a tone or hum holds its level. A clip that is not clearly steady
 * is sent on, so a doubtful clip always reaches the model's own check.
 */

/** Loudness readings this close together count as one sample. Matches the talk-mode meter (50 ms). */
export const SAMPLE_MS = 50;
/**
 * A clip is judged only after this much loud sound: shorter sounds are sent. Chosen so a single cough or word is never
 * held back, while a tone or hum that runs for a few seconds is.
 */
export const STEADY_MIN_MS = 1500;
/**
 * A steady clip's loudness varies by less than this share of its average (the coefficient of variation). Measured on made-up
 * data: a steady tone is near 0, a hum with noise under 0.1, and speech is well above 0.3. Set at 0.15 so that doubtful
 * clips fall on the side of being sent. Check against a real hum and real speech before changing it.
 */
export const STEADY_SPREAD = 0.15;

export interface LevelStats {
  count: number;
  sum: number;
  sumSquares: number;
  lastAt: number;
}

export function newLevelStats(): LevelStats {
  return { count: 0, sum: 0, sumSquares: 0, lastAt: Number.NEGATIVE_INFINITY };
}

/** Adds one loud reading, taken at `at` (ms). Readings closer than SAMPLE_MS to the last one are ignored. */
export function addLevel(stats: LevelStats, loud: number, at: number): void {
  if (at - stats.lastAt < SAMPLE_MS) return;
  stats.lastAt = at;
  stats.count += 1;
  stats.sum += loud;
  stats.sumSquares += loud * loud;
}

/** True when there was enough loud sound and its loudness barely moved. Silence and short clips are never steady. */
export function looksSteady(stats: LevelStats): boolean {
  if (stats.count * SAMPLE_MS < STEADY_MIN_MS) return false;
  const mean = stats.sum / stats.count;
  if (mean <= 0) return false;
  const variance = Math.max(0, stats.sumSquares / stats.count - mean * mean);
  return Math.sqrt(variance) / mean < STEADY_SPREAD;
}

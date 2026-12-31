import { describe, expect, it } from 'vitest';
import { addLevel, looksSteady, newLevelStats, SAMPLE_MS, STEADY_MIN_MS, type LevelStats } from '../steadySound';

/** Feeds loudness readings one sample apart, as the meter would, and returns the stats. Quiet readings are not fed. */
function feed(readings: number[], start = 0, step = SAMPLE_MS): LevelStats {
  const stats = newLevelStats();
  readings.forEach((loud, i) => addLevel(stats, loud, start + i * step));
  return stats;
}

/** A pattern repeated to a length: this is how a clip looks over time. */
const repeat = (pattern: number[], times: number) => Array.from({ length: times }, () => pattern).flat();

/** Long enough to be judged: STEADY_MIN_MS of loud samples. */
const LONG = Math.ceil(STEADY_MIN_MS / SAMPLE_MS) + 10;

describe('looksSteady', () => {
  it('calls a steady tone steady', () => {
    expect(looksSteady(feed(Array(LONG).fill(0.2)))).toBe(true);
  });

  it('calls a hum steady: its loudness only wobbles a little', () => {
    expect(looksSteady(feed(repeat([0.18, 0.2], LONG / 2)))).toBe(true);
  });

  it('does not call silence steady, because nothing loud was heard', () => {
    expect(looksSteady(newLevelStats())).toBe(false);
  });

  it('does not judge a short clip, so a short steady sound is let through to the model', () => {
    expect(looksSteady(feed(Array(10).fill(0.2)))).toBe(false);
  });

  it('does not call normal speech steady: its loudness swings between syllables', () => {
    expect(looksSteady(feed(repeat([0.05, 0.3, 0.12, 0.25, 0.04, 0.2], Math.ceil(LONG / 6))))).toBe(false);
  });

  it('does not call a quiet real speaker steady', () => {
    expect(looksSteady(feed(repeat([0.02, 0.05, 0.03, 0.045, 0.02, 0.04], Math.ceil(LONG / 6))))).toBe(false);
  });

  it('does not call a speech-and-hum recording steady, so the model hears the speech', () => {
    const speech = repeat([0.05, 0.3, 0.12, 0.25], 8);
    const hum = Array(LONG).fill(0.2);
    expect(looksSteady(feed([...speech, ...hum]))).toBe(false);
  });

  it('counts readings closer than one sample as one, so a fast meter does not look steady by count', () => {
    const stats = newLevelStats();
    for (let i = 0; i < 5; i++) addLevel(stats, i % 2 ? 0.05 : 0.3, i);
    expect(stats.count).toBe(1);
    expect(looksSteady(stats)).toBe(false);
  });
});

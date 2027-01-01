/**
 * The mix's numbers, in one place that both the export (film.ts) and the player (components/costudio/player) read. Pure: no file,
 * no process, so the browser can import it. A change here changes the export and the preview together.
 */

/** The music's gain before it is ducked and before the person's music level: the export's fixed 0.6. */
export const MUSIC_GAIN = 0.6;

/**
 * How the music goes down under the voice. The voice is the key: its level above -34 dBFS lowers the music by six to one. Measured
 * on real speech (macOS say, 100 ms windows) the music is 8 dB or more lower in every window with speech, and unchanged in a gap.
 */
export const DUCKING = { threshold: 0.02, ratio: 6, attackMs: 20, releaseMs: 400 } as const;

export function duckingFilter(): string {
  return `sidechaincompress=threshold=${DUCKING.threshold}:ratio=${DUCKING.ratio}:attack=${DUCKING.attackMs}:release=${DUCKING.releaseMs}`;
}

/** The music's level as the export applies it, before ducking: the person's level times MUSIC_GAIN. */
export function musicLevelGain(level: number): number {
  return level * MUSIC_GAIN;
}

/** The voice's gain: the person's voice level (1 is the level the voice was made at). Absent: 1. */
export function voiceGainOf(level: number | undefined): number {
  return level ?? 1;
}

/** The rate of the music's duck curve: one gain a millisecond. The export writes it, the player reads it (duck.ts). */
export const DUCK_RATE = 1000;

/** The music's gain at a film time, from the duck curve (one gain per 1/DUCK_RATE s). Past its end, the last gain holds; no curve, no duck. */
export function duckGainAt(curve: Float32Array | null, t: number): number {
  if (!curve || curve.length === 0) return 1;
  const i = Math.min(curve.length - 1, Math.max(0, Math.floor(t * DUCK_RATE + 1e-6)));
  return curve[i]!;
}

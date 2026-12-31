import { FORMAT_SIZE, LIMITS, type Format } from '@/lib/costudio/types';

export const LENGTH_PRESETS = [15, 30, 60] as const;
export const DEFAULT_LENGTH = 30;

/** A typed length in seconds, within the film limit. The reason is in plain words for the person. */
export function parseSeconds(text: string): { ok: true; seconds: number } | { ok: false; detail: string } {
  const n = Number(text.trim());
  if (!Number.isFinite(n) || text.trim() === '') return { ok: false, detail: 'Type a length in seconds, such as 45.' };
  if (n < 5) return { ok: false, detail: 'A film is at least 5 seconds.' };
  if (n > LIMITS.filmSeconds) return { ok: false, detail: `A film is at most ${LIMITS.filmSeconds / 60} minutes.` };
  return { ok: true, seconds: Math.round(n) };
}

/** The part of a frame kept clear of titles, as a share of its width or height, so a phone's edges and corners stay free. */
export function safeArea(format: Format): { side: number; top: number; bottom: number } {
  const tall = FORMAT_SIZE[format].height > FORMAT_SIZE[format].width;
  return tall ? { side: 0.08, top: 0.12, bottom: 0.14 } : { side: 0.06, top: 0.08, bottom: 0.08 };
}

const NAMES: Record<Format, string> = { '16:9': 'landscape', '9:16': 'phone', '1:1': 'square', '4:5': 'portrait' };

export function formatLabel(format: Format): string {
  return `${format} ${NAMES[format]}`;
}

/** A clip's own length for the person: whole seconds with no decimal, one decimal only when it matters (4.04 is "4 s"). */
export function clipSeconds(seconds: number): string {
  const tenths = Math.round(seconds * 10) / 10;
  return `${Number.isInteger(tenths) ? tenths.toFixed(0) : tenths.toFixed(1)} s`;
}

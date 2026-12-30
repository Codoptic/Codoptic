/** Colour reading for the checks: hex, rgb() and token references. Anything else returns undefined, so a check skips it. */
import type { Token } from '../types';

export type Rgb = [number, number, number];

const NAMED: Record<string, Rgb> = { white: [255, 255, 255], black: [0, 0, 0] };

/** Reads #rgb, #rrggbb, rgb(r, g, b) and rgba with full opacity. A see-through colour is unreadable here, so it returns undefined. */
export function parseColour(value: string): Rgb | undefined {
  const v = value.trim().toLowerCase();
  if (NAMED[v]) return NAMED[v];
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(v);
  if (hex) {
    const digits = hex[1] ?? '';
    const h = digits.length === 3 ? [...digits].map((c) => c + c).join('') : digits;
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
  }
  const rgb = /^rgba?\(\s*(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)[,\s]+(\d+(?:\.\d+)?)(?:\s*[,/]\s*(\d*\.?\d+)%?)?\s*\)$/.exec(v);
  if (rgb) {
    if (rgb[4] !== undefined && Number(rgb[4]) < 1) return undefined;
    return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  }
  return undefined;
}

/** Resolves var(--name) through the design's colour tokens, then reads the value. */
export function resolveColour(value: string | undefined, tokens: Token[]): Rgb | undefined {
  if (!value) return undefined;
  const ref = /^var\(\s*--([a-z0-9-]+)\s*\)$/i.exec(value.trim());
  if (ref) {
    const token = tokens.find((t) => t.kind === 'colour' && t.name === ref[1]);
    return token ? parseColour(token.value) : undefined;
  }
  return parseColour(value);
}

export function luminance([r, g, b]: Rgb): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

/** WCAG contrast ratio, 1 to 21. */
export function contrastRatio(a: Rgb, b: Rgb): number {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

export function toHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
}

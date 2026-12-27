/** Token numbers as people read them: 5B, 250M, 12K. Safe in the browser, so it has no file or database imports. */

const UNITS: Array<[number, string]> = [
  [1e12, 'T'],
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

export function formatTokens(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0';
  for (const [size, unit] of UNITS) {
    if (value >= size) {
      const scaled = value / size;
      return `${scaled >= 100 || Number.isInteger(scaled) ? Math.round(scaled) : Number(scaled.toFixed(1))}${unit}`;
    }
  }
  return String(Math.round(value));
}

/** Reads "5B", "250 M", "1.5b" or a plain number. Null when it is not a number of tokens. */
export function parseTokens(text: string): number | null {
  const match = /^\s*(\d+(?:\.\d+)?)\s*([tbmk]?)\s*$/i.exec(text.replace(/,/g, ''));
  if (!match) return null;
  const suffix = (match[2] ?? '').toLowerCase();
  const size = UNITS.find(([, unit]) => unit.toLowerCase() === suffix)?.[0] ?? 1;
  const value = Math.round(Number(match[1]) * size);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Two small guards for a turn's tool calls. A model that makes the same call again and again (same tool, same input) is stopped
 * on the third one in a row, whether the earlier calls worked or not. A tool name that is not real gets the nearest real name,
 * so the model can try again with it.
 */

/** Three identical calls in a row is a loop. Two is not: a check can legitimately be asked twice. */
export const REPEAT_LIMIT = 3;

export class RepeatCalls {
  private last: string | undefined;
  private count = 0;

  /** Notes one call. True when it is the third identical call in a row, so it must not run. */
  next(name: string, input: unknown): boolean {
    const key = `${name} ${stableJson(input)}`;
    this.count = key === this.last ? this.count + 1 : 1;
    this.last = key;
    return this.count >= REPEAT_LIMIT;
  }
}

/** The text the model gets for a call that is stopped as a repeat. Plain words, and a way forward. */
export const REPEAT_STOPPED = `Not run: this is the same call for the third time in a row, with the same input. Try a different way, or say what is missing. Do not repeat it.`;

/** The real tool name closest to a name that is not one, or undefined when none is close enough to be a likely slip. */
export function nearestName(name: string, names: readonly string[]): string | undefined {
  let best: { name: string; distance: number } | undefined;
  for (const candidate of names) {
    const distance = editDistance(name.toLowerCase(), candidate.toLowerCase());
    if (!best || distance < best.distance) best = { name: candidate, distance };
  }
  // A slip is a few letters out, relative to the name's length: "mail_sned" is "mail_send", not an unrelated tool.
  if (!best || best.distance === 0) return undefined;
  return best.distance <= Math.max(1, Math.floor(name.length / 4)) ? best.name : undefined;
}

/** The refusal for a tool name that is not real, with the nearest real one when there is one. */
export function unknownToolText(name: string, names: readonly string[]): string {
  const near = nearestName(name, names);
  return near ? `There is no tool called ${name}. Did you mean ${near}?` : `There is no tool called ${name}.`;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableJson(record[key])}`).join(',')}}`;
}

/** Levenshtein distance: the number of single-letter changes that turn one word into the other. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) {
      next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length]!;
}

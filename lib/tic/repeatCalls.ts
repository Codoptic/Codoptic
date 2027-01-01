/**
 * Two small guards for a turn's tool calls. A model that makes the same call again and again (same tool, same input) is stopped
 * on the third one in a row, whether the earlier calls worked or not. A tool name that is not real gets the nearest real name,
 * so the model can try again with it.
 */

/** Three identical calls in a row is a loop. Two is not: a check can legitimately be asked twice. */
export const REPEAT_LIMIT = 3;
/** Tools that wait, report progress, press a key or scroll: asking them again is how they move on, so they are never stopped. */
const MOVES_ON = /(^|_)(wait|scroll|key|status|progress)(_|$)/;

/**
 * A call is stopped only when it is the same call AND each of the last three runs of it got the same result: a scroll, a key
 * press, a wait or a job that reports a change is never stopped, because its result moves on.
 */
export class RepeatCalls {
  private readonly runs: Array<{ key: string; result: string }> = [];

  /** True when the next identical call must not run: the last three runs were this call, each with the same result. */
  blocked(name: string, input: unknown): boolean {
    if (MOVES_ON.test(name)) return false;
    const key = callKey(name, input);
    const last = this.runs.slice(-REPEAT_LIMIT);
    return last.length === REPEAT_LIMIT && last.every((run) => run.key === key && run.result === last[0]!.result);
  }

  /** Records a call that ran, with the text it got back. Any call that ran in between, such as an approved one, breaks the row. */
  note(name: string, input: unknown, result: string): void {
    this.runs.push({ key: callKey(name, input), result });
    if (this.runs.length > REPEAT_LIMIT) this.runs.shift();
  }
}

const callKey = (name: string, input: unknown): string => `${name} ${stableJson(input)}`;

/** The text the model gets for a call that is stopped as a repeat. Plain words, and a way forward. */
export const REPEAT_STOPPED = `Not run: this same call has given the same result three times in a row. Try a different way, or say what is missing. Do not repeat it.`;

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

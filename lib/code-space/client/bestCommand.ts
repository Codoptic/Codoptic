/** `/best fix the login bug` or `/best 3 fix the login bug` in the composer: the same task on several tries, the evidence chooses. */
export const BEST_TRIES_DEFAULT = 3;

export type BestRequest = { tries: number; task: string } | { error: string } | null;

export function parseBestCommand(input: string): BestRequest {
  const trimmed = input.trim();
  const match = /^\/best(?=\s|$)\s*([\s\S]*)$/.exec(trimmed);
  if (!match) return null;
  let rest = match[1]!.trim();
  let tries = BEST_TRIES_DEFAULT;
  const count = /^(\d+)(?:\s+|$)/.exec(rest);
  if (count) {
    const value = Number(count[1]);
    if (!Number.isInteger(value) || value < 2 || value > 4) return { error: 'Choose 2 to 4 tries.' };
    tries = value;
    rest = rest.slice(count[0].length).trim();
  }
  if (!rest) return { error: 'Say what the task is after /best.' };
  return { tries, task: rest };
}

/** The cost line shown before it starts. Each try is one full run. */
export const bestCostLine = (tries: number): string => `About ${tries} times one run. Each try is a full run.`;

/**
 * Memo of check commands (test, lint, typecheck, build) the agent ran during one run. A repeat of the same command in the same
 * folder, with no edited file changed since, gives the earlier result instead of starting the process again: a run made 33 to 71
 * test runs where others made about 10 (harness gaps, gap 4). It is kept per run, never written to disk, so it cannot carry a
 * result into a later run.
 */
import { createHash } from 'node:crypto';
import { ranNoTests, testsFailedInOutput } from './checkCommands';

export interface CheckCacheEntry {
  command: string;
  output: string;
  exitCode: number | null;
  durationMs: number;
  /** The artifact that holds the whole output, so a repeat can point to it. */
  artifactId: string;
}

/** Output longer than this is not stored: a repeat must give the whole result, and a clipped one would not. */
export const MAX_CACHED_CHECK_OUTPUT = 64_000;

/** The shape the run's change ledger has; only the content and the deletion flag decide whether a result is still current. */
export type ChangeLedger = Map<string, { afterContent: string; deleted?: boolean }>;

const runCaches = new WeakMap<object, Map<string, CheckCacheEntry>>();
/** Runs where a file may have changed without the change record seeing it: nothing is served or stored from then on. */
const unsureRuns = new WeakSet<object>();

/**
 * Marks the run as unsure: a background job started, a command's writes could not be seen (no git repository, or more changed
 * paths than the record holds). Running a check again is then always right, so no stored result is answered again in this run.
 */
export function markCheckUnsure(ledger: ChangeLedger): void {
  unsureRuns.add(ledger);
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** A hash of the run's changed-file state: each changed path, whether it is deleted, and the hash of what it holds now. */
export function changedStateHash(ledger: ChangeLedger): string {
  const lines = [...ledger.entries()]
    .map(([file, entry]) => `${file}\0${entry.deleted ? 'deleted' : 'present'}\0${sha256(entry.deleted ? '' : entry.afterContent)}`)
    .sort();
  return sha256(lines.join('\n'));
}

/** The key for one command in one folder at one changed-file state. */
export function checkCacheKey(command: string, cwd: string, stateHash: string): string {
  return sha256(JSON.stringify([command, cwd, stateHash]));
}

export function lookupCheck(ledger: ChangeLedger, key: string): CheckCacheEntry | undefined {
  if (unsureRuns.has(ledger)) return undefined;
  return runCaches.get(ledger)?.get(key);
}

/**
 * Stores a result only when repeating it is safe: it passed with exit code 0, its output is whole, and it reports no failing tests
 * and no run that found nothing to test. A command that changed files while it ran is never stored (the caller checks that).
 */
export function storeCheck(
  ledger: ChangeLedger,
  key: string,
  result: { command: string; status: string; output: string; exitCode?: number | null; durationMs: number; timedOut?: boolean },
  artifactId: string,
): boolean {
  if (unsureRuns.has(ledger)) return false;
  if (result.status !== 'passed' || result.timedOut || result.exitCode !== 0) return false;
  if (result.output.length > MAX_CACHED_CHECK_OUTPUT) return false;
  if (testsFailedInOutput(result.output) || ranNoTests(result.output)) return false;
  let cache = runCaches.get(ledger);
  if (!cache) {
    cache = new Map();
    runCaches.set(ledger, cache);
  }
  cache.set(key, { command: result.command, output: result.output, exitCode: result.exitCode ?? null, durationMs: result.durationMs, artifactId });
  return true;
}

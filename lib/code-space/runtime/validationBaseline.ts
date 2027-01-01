/**
 * Which validation failures did this run cause?
 *
 * Validation runs the project's own checks after the agent's edits. A check that already failed before the run (a build
 * that needs DATABASE_URL, a lint error in a file nobody touched) used to count against the run and send the agent into
 * repair: on re-bench round 1, a run asked only to write SPEC.md spent 14 minutes and 6M tokens installing vite to fix
 * a build it never broke, and changed package.json doing it. CI answers this with a baseline: only new failures count.
 *
 * Here the baseline is the same command run with the run's files put back as they were. A failure is pre-existing only
 * when the baseline fails too and the run's output has no failure line the baseline lacks, counted with repeats; output
 * with no recognisable failure line is never called pre-existing. The baseline is skipped when the run changed files
 * outside its ledger (through the shell), since those would not be put back and the comparison would be unfaithful.
 *
 * Crash safety: before any file is put back, the run's versions are written to a recovery journal; an interrupted
 * baseline is replayed from it on the next run. A file a check rewrote during the baseline (a formatter, a snapshot
 * update) is set aside next to the journal, and the run's version is restored over it.
 */
import { removeEmptyFolders } from './agentScratch';
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { ranNoTests, testsFailedInOutput } from './checkCommands';
import type { LedgerEntry } from './tools/context';
import type { TerminalCommand } from './terminalPolicy';
import type { ValidationRunResult } from './validationRunner';

const execFileAsync = promisify(execFile);

/** Files no check builds, tests or type-checks: prose and images. MDX is excluded (docs sites compile it), and so is .txt (requirements.txt). */
const NON_CODE = /\.(?:md|markdown|rst|adoc|asciidoc|png|jpe?g|gif|webp|ico|bmp)$/i;
const NON_CODE_NAMES = /(?:^|\/)(?:LICEN[CS]E|NOTICE|AUTHORS|CHANGELOG|CODEOWNERS)$/i;

export function isNonCode(file: string): boolean {
  const normalized = file.replace(/\\/g, '/');
  return NON_CODE.test(normalized) || NON_CODE_NAMES.test(normalized);
}

/** True when every changed file is prose or an image, so no build, test, typecheck or lint result can depend on it. */
export function isDocumentationOnlyChange(paths: string[]): boolean {
  return paths.length > 0 && paths.every(isNonCode);
}

/**
 * Files git sees as changed or untracked, relative to the root; null outside a git repository. Used to see changes the run
 * made through the shell, which the edit ledger does not record.
 */
export async function gitChangedPaths(root: string): Promise<string[] | null> {
  try {
    // Stay inside this project. A folder opened below a larger repository would otherwise list that repository's changes.
    const git = { cwd: root, env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 };
    const [{ stdout }, { stdout: prefixOut }] = await Promise.all([
      execFileAsync('git', ['status', '--porcelain', '-uall', '-z', '--', '.'], git),
      execFileAsync('git', ['rev-parse', '--show-prefix'], git),
    ]);
    const prefix = prefixOut.trim();
    const relative = (file: string) => (prefix && file.startsWith(prefix) ? file.slice(prefix.length) : file);
    const entries = stdout.split('\0').filter(Boolean);
    const paths: string[] = [];
    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index]!;
      const status = entry.slice(0, 2);
      paths.push(relative(entry.slice(3)));
      // A rename or copy is followed by its source path.
      if (status.includes('R') || status.includes('C')) index += 1;
    }
    return paths;
  } catch {
    return null;
  }
}

/**
 * The run changed only prose or images: its ledger says so and, in a git repository, so does git, so a dependency bump or
 * a generated file written through the shell still gets the project's checks.
 */
export async function changedOnlyDocumentation(root: string, ledgerPaths: string[]): Promise<boolean> {
  if (!isDocumentationOnlyChange(ledgerPaths)) return false;
  const changed = await gitChangedPaths(root);
  return changed === null || changed.every(isNonCode);
}

/** Lines that report a failure, with numbers, times and hashes normalised, counted: a second copy of an old error is a new failure. */
export function failureLines(output: string): Map<string, number> {
  const lines = new Map<string, number>();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.replace(/\x1b\[[0-9;]*m/g, '').trim();
    if (!line || !/\b(?:error|errors|fail|failed|failure|failing|exception|not ok|assert(?:ion)?)\b|[✗×✘]/i.test(line)) continue;
    const key = line
      .toLowerCase()
      .replace(/\b[0-9a-f]{7,}\b/g, '#')
      .replace(/\d+(?:\.\d+)?\s*(?:ms|s|m)\b/g, '#t')
      .replace(/\d+/g, '#')
      .replace(/\s+/g, ' ');
    lines.set(key, (lines.get(key) ?? 0) + 1);
  }
  return lines;
}

/**
 * The run's failure is pre-existing when the baseline failed too, the run's output has at least one failure line, and none of
 * its failure lines occurs more often than in the baseline. Anything else stays the run's own.
 */
export function sameFailureAsBaseline(run: ValidationRunResult, baseline: ValidationRunResult): boolean {
  if (baseline.status !== 'failed') return false;
  const before = failureLines(baseline.output || '');
  const after = failureLines(run.output || '');
  if (!after.size) return false;
  for (const [line, count] of after) if (count > (before.get(line) ?? 0)) return false;
  return true;
}

type RunCommand = (command: TerminalCommand) => Promise<ValidationRunResult | undefined>;

const JOURNAL_DIR = '.agent/baseline';
const JOURNAL = `${JOURNAL_DIR}/restore.json`;

interface JournalEntry {
  file: string;
  /** The run's version, or null when the run deleted the file. */
  content: string | null;
}

/** A test command that ran no tests and reported no failure: it shows nothing, one way or the other. */
const ranNothing = (run: ValidationRunResult) => ranNoTests(run.output || '') && !testsFailedInOutput(run.output || '');

/**
 * Such a command does not block when it ran nothing before the run too. A project with no tests had `npm test` as a mission check, so
 * a one-line fix that was told to touch nothing else could never pass it, and waited until its time ran out (30 Dec 2026).
 */
const showsNothing = (result: ValidationRunResult): ValidationRunResult => ({
  ...result,
  status: 'skipped',
  preExisting: true,
  output: `It ran no tests, before this run's changes as well, so it shows nothing and does not block.\n\n${result.output ?? ''}`,
});

/**
 * Re-run each failed command on the files as they were before the run, and mark the failures that were already there.
 * A pre-existing failure becomes `skipped` with `preExisting: true` and a note in its output: it is reported, but it
 * neither triggers repair nor blocks the verdict. Baselines are cached per command for the rest of the run. Any error
 * while taking a baseline leaves the results as they were.
 */
export async function markPreExistingFailures(input: {
  root: string;
  results: ValidationRunResult[];
  commands: TerminalCommand[];
  ledger: Map<string, LedgerEntry>;
  runCommand: RunCommand;
  cache?: Map<string, ValidationRunResult>;
  signal?: AbortSignal;
}): Promise<ValidationRunResult[]> {
  const failed = input.results.filter((result) => result.status === 'failed');
  if (!failed.length || !input.ledger.size || input.signal?.aborted) return input.results;
  const display = (command: TerminalCommand) => [command.command, ...command.args].join(' ');
  const byDisplay = new Map(input.commands.map((command) => [display(command), command] as const));
  const cache = input.cache ?? new Map<string, ValidationRunResult>();
  const missing = failed.filter((result) => !cache.has(result.command) && byDisplay.has(result.command));
  const ledgerPaths = new Set(Array.from(input.ledger.keys()).map((file) => file.replace(/\\/g, '/')));
  const outsideLedger = (file: string) => !ledgerPaths.has(file) && !file.startsWith('.agent/') && !file.startsWith('.codoptic/missions/');
  if (missing.length) {
    try {
      await recoverInterruptedBaseline(input.root);
      // Changes made through the shell are not in the ledger and would not be put back: no faithful baseline exists.
      const changed = await gitChangedPaths(input.root);
      if (changed && changed.some(outsideLedger)) return input.results;
      const restore = await restoreOriginals(input.root, input.ledger);
      try {
        for (const result of missing) {
          if (input.signal?.aborted) break;
          const baseline = await input.runCommand(byDisplay.get(result.command)!);
          if (baseline) cache.set(result.command, baseline);
        }
      } finally {
        await restore();
      }
    } catch {
      return input.results;
    }
  }
  // "No tests before either" lets a check through, so it needs git to say that no shell command removed any behind the ledger.
  const empty = failed.some((result) => ranNothing(result) && cache.has(result.command) && ranNothing(cache.get(result.command)!));
  const changed = empty ? await gitChangedPaths(input.root) : null;
  const comparable = changed !== null && !changed.some(outsideLedger);
  return input.results.map((result) => {
    const baseline = result.status === 'failed' ? cache.get(result.command) : undefined;
    if (!baseline) return result;
    if (comparable && ranNothing(result) && ranNothing(baseline)) return showsNothing(result);
    if (!sameFailureAsBaseline(result, baseline)) return baseline.status === 'failed' ? { ...result, outputBefore: baseline.output ?? '' } : result;
    return {
      ...result,
      status: 'skipped',
      preExisting: true,
      output: `Fails the same way without this run's changes, so it is not caused by them.\n\n${result.output ?? ''}`,
    };
  });
}

/** A path inside the root that is not reached through a symlink, or null. */
async function safePath(root: string, file: string): Promise<string | null> {
  const base = path.resolve(root);
  const abs = path.resolve(base, file);
  if (!abs.startsWith(base + path.sep)) return null;
  const realBase = await fs.realpath(base);
  let dir = path.dirname(abs);
  while (true) {
    const real = await fs.realpath(dir).catch(() => null);
    if (real !== null) {
      if (real !== realBase && !real.startsWith(realBase + path.sep)) return null;
      break;
    }
    dir = path.dirname(dir);
  }
  const stat = await fs.lstat(abs).catch(() => null);
  return stat?.isSymbolicLink() ? null : abs;
}

async function writeJournal(root: string, entries: JournalEntry[]): Promise<void> {
  await fs.mkdir(path.join(root, JOURNAL_DIR), { recursive: true });
  const target = path.join(root, JOURNAL);
  await fs.writeFile(`${target}.tmp`, JSON.stringify({ version: 1, entries }), 'utf8');
  await fs.rename(`${target}.tmp`, target);
}

async function putBack(root: string, entries: JournalEntry[], placed: Map<string, string | null>): Promise<void> {
  for (const { file, content } of entries) {
    const abs = await safePath(root, file);
    if (!abs) continue;
    const now = await fs.readFile(abs, 'utf8').catch(() => null);
    const expected = placed.get(file);
    // Something rewrote the file while the baseline ran (a formatter, a snapshot update): keep its version aside.
    if (expected !== undefined && now !== null && now !== expected && now !== content) {
      const aside = path.join(root, JOURNAL_DIR, 'set-aside', file);
      await fs.mkdir(path.dirname(aside), { recursive: true });
      await fs.writeFile(aside, now, 'utf8');
    }
    if (content === null) await fs.rm(abs, { force: true });
    else {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, 'utf8');
    }
  }
}

/** Put back the run's files if a baseline was interrupted (a crash or a kill while the original files were in place). */
export async function recoverInterruptedBaseline(root: string): Promise<number> {
  const raw = await fs.readFile(path.join(root, JOURNAL), 'utf8').catch(() => null);
  if (raw === null) return 0;
  const journal = JSON.parse(raw) as { entries: JournalEntry[] };
  await putBack(root, journal.entries, new Map());
  await fs.rm(path.join(root, JOURNAL), { force: true });
  return journal.entries.length;
}

/** Runs `work` with the run's files as they were before it, then puts the run's versions back. */
export async function asBefore<T>(root: string, ledger: Map<string, LedgerEntry>, work: () => Promise<T>): Promise<T> {
  await recoverInterruptedBaseline(root);
  const restore = await restoreOriginals(root, ledger);
  try {
    return await work();
  } finally {
    await restore();
  }
}

/** Put every changed file back as it was before the run. The returned function restores the run's versions. */
async function restoreOriginals(root: string, ledger: Map<string, LedgerEntry>): Promise<() => Promise<void>> {
  const entries: JournalEntry[] = [];
  const targets: Array<{ file: string; abs: string; entry: LedgerEntry }> = [];
  for (const [file, entry] of ledger) {
    const abs = await safePath(root, file);
    if (!abs) continue;
    targets.push({ file, abs, entry });
    entries.push({ file, content: entry.deleted ? null : entry.afterContent });
  }
  // The run's versions are on disk in the journal before any file changes.
  await writeJournal(root, entries);
  const placed = new Map<string, string | null>();
  const restore = async () => {
    await putBack(root, entries, placed);
    await fs.rm(path.join(root, JOURNAL), { force: true });
    await removeEmptyFolders(path.join(root, JOURNAL_DIR), path.join(root, '.agent'));
  };
  try {
    for (const { file, abs, entry } of targets) {
      if (entry.existedBefore) {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, entry.beforeContent, 'utf8');
        placed.set(file, entry.beforeContent);
      } else {
        await fs.rm(abs, { force: true });
        placed.set(file, null);
      }
    }
  } catch (error) {
    await restore();
    throw error;
  }
  return restore;
}

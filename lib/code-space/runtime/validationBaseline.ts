/**
 * Which validation failures did this run cause?
 *
 * Validation runs the project's own checks after the agent's edits. A check that already failed before the run (a build
 * that needs DATABASE_URL, a lint error in a file nobody touched) used to count against the run and send the agent into
 * repair: on re-bench round 1, a run asked only to write SPEC.md spent 14 minutes and 6M tokens installing vite to fix
 * a build it never broke, and changed package.json doing it. CI answers this with a baseline: only new failures count.
 *
 * Here the baseline is the same command run with the run's files put back as they were. A failure whose failure lines
 * all appear in the baseline's failure lines is pre-existing; any new failure line, or a baseline that passes, keeps
 * it the run's own. Files are restored afterwards, and a file someone else changed meanwhile is left as they left it.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { LedgerEntry } from './tools/context';
import type { TerminalCommand } from './terminalPolicy';
import type { ValidationRunResult } from './validationRunner';

/** Files no check builds, tests or type-checks: prose and images. MDX is excluded, since docs sites compile it. */
const NON_CODE = /\.(?:md|markdown|txt|rst|adoc|asciidoc|png|jpe?g|gif|webp|ico|bmp)$/i;
const NON_CODE_NAMES = /(?:^|\/)(?:LICEN[CS]E|NOTICE|AUTHORS|CHANGELOG|CODEOWNERS)$/i;

/** True when every changed file is prose or an image, so no build, test, typecheck or lint result can depend on it. */
export function isDocumentationOnlyChange(paths: string[]): boolean {
  return paths.length > 0 && paths.every((file) => NON_CODE.test(file) || NON_CODE_NAMES.test(file.replace(/\\/g, '/')));
}

/** Lines that report a failure, with numbers, times and hashes normalised so two runs of one failure compare equal. */
export function failureLines(output: string): Set<string> {
  const lines = new Set<string>();
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || !/\b(?:error|errors|fail|failed|failure|failing|exception|not ok|assert(?:ion)?)\b|[✗×✘]/i.test(line)) continue;
    lines.add(
      line
        .toLowerCase()
        .replace(/\x1b\[[0-9;]*m/g, '')
        .replace(/\b[0-9a-f]{7,}\b/g, '#')
        .replace(/\d+(?:\.\d+)?\s*(?:ms|s|m)\b/g, '#t')
        .replace(/\d+/g, '#')
        .replace(/\s+/g, ' '),
    );
  }
  return lines;
}

/** The run's failure is pre-existing when the baseline failed too and the run adds no failure line of its own. */
export function sameFailureAsBaseline(run: ValidationRunResult, baseline: ValidationRunResult): boolean {
  if (baseline.status !== 'failed') return false;
  const before = failureLines(baseline.output || '');
  const after = failureLines(run.output || '');
  for (const line of after) if (!before.has(line)) return false;
  return true;
}

type RunCommand = (command: TerminalCommand) => Promise<ValidationRunResult | undefined>;

/**
 * Re-run each failed command on the files as they were before the run, and mark the failures that were already there.
 * A pre-existing failure becomes `skipped` with `preExisting: true` and a note in its output: it is reported, but it
 * neither triggers repair nor blocks the verdict. Baselines are cached per command for the rest of the run.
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
  if (missing.length) {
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
  }
  return input.results.map((result) => {
    const baseline = result.status === 'failed' ? cache.get(result.command) : undefined;
    if (!baseline || !sameFailureAsBaseline(result, baseline)) return result;
    return {
      ...result,
      status: 'skipped',
      preExisting: true,
      output: `Fails the same way without this run's changes, so it is not caused by them.\n\n${result.output ?? ''}`,
    };
  });
}

/** Put every changed file back as it was before the run. The returned function restores the run's versions. */
async function restoreOriginals(root: string, ledger: Map<string, LedgerEntry>): Promise<() => Promise<void>> {
  const written: Array<{ abs: string; entry: LedgerEntry; placed: string | null }> = [];
  const restore = async () => {
    for (const { abs, entry, placed } of written) {
      const now = await fs.readFile(abs, 'utf8').catch(() => null);
      // Someone changed the file while the baseline ran: their version stays.
      if (now !== placed) continue;
      if (entry.deleted) await fs.rm(abs, { force: true });
      else {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, entry.afterContent, 'utf8');
      }
    }
  };
  try {
    for (const [file, entry] of ledger) {
      const abs = path.resolve(root, file);
      if (!abs.startsWith(path.resolve(root) + path.sep)) continue;
      if (entry.existedBefore) {
        await fs.mkdir(path.dirname(abs), { recursive: true });
        await fs.writeFile(abs, entry.beforeContent, 'utf8');
        written.push({ abs, entry, placed: entry.beforeContent });
      } else {
        await fs.rm(abs, { force: true });
        written.push({ abs, entry, placed: null });
      }
    }
  } catch (error) {
    await restore();
    throw error;
  }
  return restore;
}

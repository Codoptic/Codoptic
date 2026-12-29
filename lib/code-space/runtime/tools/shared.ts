import path from 'node:path';
import { promises as fs } from 'node:fs';
import { createCheckpointFromSnapshots, type FileCheckpoint } from '../checkpointManager';
import type { CodeAgentContext } from './context';

/** ~6k tokens: large enough to read a real file window, small enough to keep many turns in context. */
export const MAX_TOOL_OUTPUT = 24_000;

export function clip(output: string): string {
  return output.length > MAX_TOOL_OUTPUT
    ? `${output.slice(0, MAX_TOOL_OUTPUT)}\n…[truncated; ${output.length - MAX_TOOL_OUTPUT} more chars]`
    : output;
}

export function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function formatUnresolvedEditFailures(ctx: CodeAgentContext): string {
  return Array.from(ctx.editFailures.entries())
    .filter(
      ([path, failures]) =>
        failures.length > 0 &&
        !path.startsWith('.agent/tests/') &&
        !ctx.ledger.has(path) &&
        !ctx.proposedFiles.has(path),
    )
    .flatMap(([path, failures]) =>
      failures.map(
        (failure) =>
          `- ${path} [${failure.code}]${failure.line ? ` line ${failure.line}` : ''}: ${failure.message}`,
      ),
    )
    .join('\n');
}

export function buildEditEscalationDirective(ctx: CodeAgentContext): string {
  const detail = formatUnresolvedEditFailures(ctx);
  if (!detail) {
    return 'You returned without applying or proposing any edits. Re-read the target files, issue corrected edit_file calls, and do not call attempt_completion until at least one edit succeeds.';
  }
  return [
    'You attempted to finish without resolving recoverable edit_file failures. This is not allowed.',
    'Recoverable diagnostics MUST be retried — re-read the failing range and issue a smaller, corrected edit_file before attempt_completion.',
    '',
    detail,
    '',
    'After 2 failed retries on the same file: read_file the target range, choose a shorter old_string, and retry edit_file.',
  ].join('\n');
}

export function locateSearchAnchor(content: string, search: string): number | undefined {
  const lines = content.split('\n');
  const needle = search
    .split('\n')
    .find((line) => line.trim())
    ?.trim();
  if (!needle) return undefined;
  for (let index = 0; index < lines.length; index += 1) {
    if (lines[index]?.includes(needle)) return index + 1;
  }
  return undefined;
}

/** Build a run-level checkpoint capturing every touched file's original content. */
export async function createRunRevertCheckpoint(
  ctx: CodeAgentContext,
): Promise<FileCheckpoint | null> {
  if (!ctx.ledger.size) return null;
  const snapshots = Array.from(ctx.ledger.entries()).map(([filePath, entry]) => ({
    path: filePath,
    content: entry.existedBefore ? entry.beforeContent : null,
    existed: entry.existedBefore,
  }));
  return createCheckpointFromSnapshots({
    projectId: ctx.projectId,
    projectRoot: ctx.root,
    runId: ctx.runId,
    reason: `Revert all Code-mode changes for ${ctx.runId}`,
    snapshots,
  });
}

/**
 * A file whose text comes in later replies is made empty first. When a run is stopped before any of it came, the empty file
 * is not a change anyone asked for, so it goes. One that already has text, or that was there before the run, is left alone.
 */
export async function dropEmptyPlaceholders(ctx: CodeAgentContext): Promise<void> {
  const waiting = [ctx.longWrite?.path, ...(ctx.longWrite?.queue ?? []).map((file) => file.path), ...(ctx.unfinishedFiles ?? [])];
  for (const filePath of new Set(waiting)) {
    const entry = filePath ? ctx.ledger.get(filePath) : undefined;
    if (!filePath || !entry || entry.existedBefore || entry.afterContent !== '') continue;
    const onDisk = path.join(ctx.root, filePath);
    const size = await fs.stat(onDisk).then((info) => info.size, () => null);
    if (size !== null && size > 0) continue;
    await fs.rm(onDisk, { force: true });
    ctx.ledger.delete(filePath);
  }
}

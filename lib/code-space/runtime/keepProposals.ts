import { promises as fs } from 'node:fs';
import path from 'node:path';
import { intendedAfter, isPartialApply } from '@/lib/code-space/hunkApply';
import type { FileCheckpoint } from './checkpointManager';
import { applyPatchFiles, PatchApplyError } from './patchApply';
import type { PendingValidationFile, PendingValidationRecord } from './pendingValidation';

/** What a file holds now; null when it is not there. */
export async function textOnDisk(root: string, filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(path.join(root, filePath), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

const wanted = (file: PendingValidationFile) => (file.deleted ? '' : intendedAfter(file.path, file.beforeContent, file.afterContent, file.hunkStatus));
const isUntouched = (file: PendingValidationFile, now: string | null) => (file.existedBefore ? now === file.beforeContent : now === null);
const isWritten = (file: PendingValidationFile, now: string | null) => (file.deleted ? now === null : now === wanted(file));
const isPartial = (file: PendingValidationFile, now: string | null) => !file.deleted && isPartialApply(file.path, file.beforeContent, file.afterContent, now);

/** Records saved before `proposed` existed are read from the disk: a proposal is one where no file was written. */
export async function wasOnlyProposed(record: PendingValidationRecord): Promise<boolean> {
  if (record.proposed !== undefined) return record.proposed;
  const untouched = await Promise.all(record.files.map(async (file) => isUntouched(file, await textOnDisk(record.projectRoot, file.path))));
  return record.files.length > 0 && untouched.every(Boolean);
}

export type KeptProposals = { ok: true; files: PendingValidationFile[]; checkpoint: FileCheckpoint | null } | { ok: false; reason: string };

/**
 * "Keep and check" on proposals: writes the ones still waiting, all or none, before anything is checked. The step was
 * missing, so the checks ran on the old code, passed, and the run said the files were updated (QA2, testers 1 and 3).
 */
export async function keepProposals(record: PendingValidationRecord, decided: readonly string[]): Promise<KeptProposals> {
  const settled = new Set(decided);
  const files: PendingValidationFile[] = [];
  const waiting: PendingValidationFile[] = [];
  for (const file of record.files) {
    const now = await textOnDisk(record.projectRoot, file.path);
    if (settled.has(file.path)) {
      // Turned down: it is not part of what this run changed.
      if (!isUntouched(file, now)) files.push(file);
      continue;
    }
    files.push(file);
    if (!isWritten(file, now)) waiting.push(isPartial(file, now) && now !== null ? { ...file, beforeContent: now, afterContent: wanted(file), existedBefore: true } : { ...file, afterContent: wanted(file) });
  }
  if (!waiting.length) return { ok: true, files, checkpoint: null };
  try {
    const result = await applyPatchFiles({
      root: record.projectRoot,
      projectId: record.projectName,
      runId: record.runId,
      patchId: `patch:${record.runId}:keep`,
      // The checks that follow report a file that does not parse, and the repair step fixes it.
      allowSyntaxErrors: true,
      files: waiting,
    });
    return { ok: true, files, checkpoint: result.checkpoint };
  } catch (error) {
    if (!(error instanceof PatchApplyError)) throw error;
    const changed = ((error.details as { conflicts?: Array<{ path: string }> } | undefined)?.conflicts ?? []).map((conflict) => conflict.path);
    return {
      ok: false,
      reason:
        error.code === 'PATCH_CONFLICT' && changed.length
          ? `Nothing was written, because ${changed.join(', ')} changed after these changes were proposed. Ask for the change again to build on the file as it is now, or undo these changes.`
          : `Nothing was written. ${error.message}`,
    };
  }
}

/** For "Undo them all" on proposals: only files that hold the proposed text go back. Anything else is the person's own. */
export async function proposalsToRevert(record: PendingValidationRecord): Promise<{ revert: PendingValidationFile[]; left: string[] }> {
  const revert: PendingValidationFile[] = [];
  const left: string[] = [];
  for (const file of record.files) {
    const now = await textOnDisk(record.projectRoot, file.path);
    if (isWritten(file, now) || isPartial(file, now)) revert.push(file);
    else if (!isUntouched(file, now)) left.push(file.path);
  }
  return { revert, left };
}

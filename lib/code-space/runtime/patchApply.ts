import { unifiedDiff } from '@/lib/code-space/lineDiff';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { validateSyntaxLightweight } from '@/lib/code-space/agent/editBlocks';
import { randomBytes } from 'node:crypto';
import { createFileCheckpoint } from './checkpointManager';
import { isRealPathInside } from './filePaths';
import { beginWrite } from './toolDeadline';
import { isProtectedWriteTarget } from '@/lib/security/pathGuard';
import { normalizeContextPath } from './repoMap';

export interface PatchApplyFile {
  path: string;
  beforeContent: string;
  afterContent: string;
  existedBefore?: boolean;
  deleted?: boolean;
}

export interface PatchApplyConflict {
  path: string;
  line: number;
  column: number;
  currentPreview: string;
  expectedPreview: string;
}

export interface PatchApplyResult {
  status: 'applied' | 'already_applied';
  filesChanged: string[];
  alreadyApplied: string[];
  unifiedDiff: string;
  checkpoint: Awaited<ReturnType<typeof createFileCheckpoint>> | null;
  appliedAt: number;
}

export class PatchApplyError extends Error {
  constructor(
    message: string,
    readonly code: 'PATCH_CONFLICT' | 'AST_PREVALIDATION_FAILED' | 'INVALID_PATH',
    readonly details?: unknown,
    readonly status = 409,
  ) {
    super(message);
  }
}

export function resolvePatchTarget(root: string, relativePath: string): string {
  const normalized = normalizeContextPath(relativePath);
  if (!normalized || normalized.startsWith('../') || normalized.includes('/../')) {
    throw new PatchApplyError(`Invalid patch path: ${relativePath}`, 'INVALID_PATH', undefined, 400);
  }
  const target = path.resolve(root, normalized);
  if (target !== root && !target.startsWith(`${root}${path.sep}`)) {
    throw new PatchApplyError(`Path escapes project root: ${relativePath}`, 'INVALID_PATH', undefined, 400);
  }
  return target;
}

/**
 * Symlink guard for writes. Root Cause vs Logic: containment was lexical only, so a cloned repo
 * with `config.js -> ~/.zshrc` let edit_file write through the link. The real path of the target
 * (or its nearest existing parent) must stay inside the real root, and the target itself may not
 * be a symlink.
 */
export async function assertWritableTarget(root: string, target: string, displayPath: string): Promise<void> {
  // Every writer passes here. A hook or a filter driver written into .git runs later as code, so .git and the credential
  // folders are closed to patches as they are to the file editor.
  if (isProtectedWriteTarget(path.relative(root, target).split(path.sep).join('/'))) {
    throw new PatchApplyError(`Refusing to write into version-control or credential files: ${displayPath}`, 'INVALID_PATH', undefined, 400);
  }
  if (!(await isRealPathInside(root, target))) {
    throw new PatchApplyError(`Path resolves outside the project root: ${displayPath}`, 'INVALID_PATH', undefined, 400);
  }
  try {
    const stat = await fs.lstat(target);
    if (stat.isSymbolicLink()) {
      throw new PatchApplyError(`Refusing to write through a symlink: ${displayPath}`, 'INVALID_PATH', undefined, 400);
    }
    if (stat.isDirectory()) {
      throw new PatchApplyError(`Patch target is a directory: ${displayPath}`, 'INVALID_PATH', undefined, 400);
    }
  } catch (error) {
    if (error instanceof PatchApplyError) throw error;
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function assertStillInside(root: string, target: string): Promise<void> {
  if (!(await isRealPathInside(root, target))) {
    throw new PatchApplyError(`Path resolves outside the project root: ${path.relative(root, target)}`, 'INVALID_PATH', undefined, 400);
  }
}

/** Write via a sibling temp file and rename, so a crash never leaves a half-written file. */
async function atomicWrite(root: string, target: string, content: string, fallbackMode?: number): Promise<void> {
  // The containment check runs again at each step that touches the disk (audit PA-9). A parent folder swapped
  // for a symlink after the first check is caught before the temp file is created and before the rename.
  // Node's fs has no openat, so a swap inside the window between this check and the rename is not closed.
  await assertStillInside(root, target);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await assertStillInside(root, target);
  const temp = `${target}.codoptic-${randomBytes(4).toString('hex')}.tmp`;
  // Keep the file's permissions (an executable script stays executable after an edit). A file that was
  // deleted has no mode on disk, so a rollback passes the mode recorded before the delete (audit PA-6).
  const mode = (await fs.stat(target).then((info) => info.mode & 0o7777).catch(() => undefined)) ?? fallbackMode;
  try {
    await fs.writeFile(temp, content, mode === undefined ? 'utf8' : { encoding: 'utf8', mode });
    if (mode !== undefined) await fs.chmod(temp, mode);
    await assertStillInside(root, target);
    await fs.rename(temp, target);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => undefined);
    throw error;
  }
}

function firstDifference(a: string, b: string): { index: number; line: number; column: number } | null {
  const max = Math.max(a.length, b.length);
  for (let index = 0; index < max; index += 1) {
    if (a[index] === b[index]) continue;
    const prefix = a.slice(0, index);
    const lines = prefix.split('\n');
    const lastLine = lines[lines.length - 1] ?? '';
    return { index, line: lines.length, column: lastLine.length + 1 };
  }
  return null;
}

/** One apply at a time per project root: two applies that read the same file would both report success (audit PA-1). */
const applyLocks = new Map<string, Promise<unknown>>();

export function applyPatchFiles(options: {
  root: string;
  projectId: string;
  runId?: string;
  patchId: string;
  files: PatchApplyFile[];
  /** Write files that do not parse. The agent's own edits do, and report the errors afterwards; a user's accept does not. */
  allowSyntaxErrors?: boolean;
}): Promise<PatchApplyResult> {
  const previous = applyLocks.get(options.root) ?? Promise.resolve();
  const next = previous.then(() => applyPatchFilesUnlocked(options), () => applyPatchFilesUnlocked(options));
  applyLocks.set(options.root, next.catch(() => undefined));
  return next;
}

async function applyPatchFilesUnlocked({
  root,
  projectId,
  runId,
  patchId,
  files,
  allowSyntaxErrors,
}: {
  root: string;
  projectId: string;
  runId?: string;
  patchId: string;
  files: PatchApplyFile[];
  /** Write files that do not parse. The agent's own edits do, and report the errors afterwards; a user's accept does not. */
  allowSyntaxErrors?: boolean;
}): Promise<PatchApplyResult> {
  const alreadyApplied: string[] = [];
  const conflicts: PatchApplyConflict[] = [];

  for (const file of files) {
    const target = resolvePatchTarget(root, file.path);
    await assertWritableTarget(root, target, file.path);
    let current = '';
    let fileExists = true;
    try {
      current = await fs.readFile(target, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      fileExists = false;
    }

    if (file.existedBefore === false && fileExists) {
      const diff = firstDifference(current, file.beforeContent) ?? { index: 0, line: 1, column: 1 };
      conflicts.push({
        path: file.path,
        line: diff.line,
        column: diff.column,
        currentPreview: current.slice(Math.max(0, diff.index - 160), diff.index + 160),
        expectedPreview: '(file did not exist when patch was proposed)',
      });
      continue;
    }

    if (file.existedBefore === true && !fileExists) {
      conflicts.push({
        path: file.path,
        line: 1,
        column: 1,
        currentPreview: '(file is missing)',
        expectedPreview: file.beforeContent.slice(0, 320),
      });
      continue;
    }

    if (file.deleted) {
      if (!fileExists) {
        alreadyApplied.push(file.path);
        continue;
      }
      if (current !== file.beforeContent) {
        const diff = firstDifference(current, file.beforeContent) ?? { index: 0, line: 1, column: 1 };
        conflicts.push({
          path: file.path,
          line: diff.line,
          column: diff.column,
          currentPreview: current.slice(Math.max(0, diff.index - 160), diff.index + 160),
          expectedPreview: file.beforeContent.slice(Math.max(0, diff.index - 160), diff.index + 160),
        });
      }
      continue;
    }

    if (current === file.afterContent && (file.existedBefore !== false || fileExists)) {
      alreadyApplied.push(file.path);
      continue;
    }
    if (file.existedBefore !== false && current !== file.beforeContent) {
      const diff = firstDifference(current, file.beforeContent) ?? { index: 0, line: 1, column: 1 };
      conflicts.push({
        path: file.path,
        line: diff.line,
        column: diff.column,
        currentPreview: current.slice(Math.max(0, diff.index - 160), diff.index + 160),
        expectedPreview: file.beforeContent.slice(Math.max(0, diff.index - 160), diff.index + 160),
      });
    }
  }

  if (conflicts.length) {
    throw new PatchApplyError(
      'Patch conflict. The file changed since the proposal was created. Refresh the diff or regenerate the patch from the latest file content.',
      'PATCH_CONFLICT',
      { conflicts, alreadyApplied },
      409,
    );
  }

  if (alreadyApplied.length === files.length) {
    return { status: 'already_applied', filesChanged: [], alreadyApplied, unifiedDiff: '', checkpoint: null, appliedAt: Date.now() };
  }

  const filesToWrite = files.filter((file) => !alreadyApplied.includes(file.path));
  const checkpoint = await createFileCheckpoint({
    projectId,
    projectRoot: root,
    runId,
    reason: `before applying ${patchId}`,
    files: filesToWrite.map((file) => file.path),
  });

  for (const file of allowSyntaxErrors ? [] : filesToWrite) {
    if (file.deleted) continue;
    const diagnostics = validateSyntaxLightweight(file.path, file.afterContent, file.existedBefore === false ? undefined : file.beforeContent);
    if (diagnostics.length) {
      throw new PatchApplyError(`Patch failed syntax pre-validation in ${file.path}.`, 'AST_PREVALIDATION_FAILED', { diagnostics, checkpoint }, 422);
    }
  }

  // All-or-nothing: if any write fails, put back every file already touched (H8).
  const written: PatchApplyFile[] = [];
  const priorModes = new Map<string, number>();
  try {
    beginWrite();
    for (const file of filesToWrite) {
      const target = resolvePatchTarget(root, file.path);
      const prior = await fs.stat(target).catch(() => null);
      if (prior) priorModes.set(file.path, prior.mode & 0o7777);
      if (file.deleted) await fs.unlink(target);
      else await atomicWrite(root, target, file.afterContent);
      written.push(file);
    }
  } catch (error) {
    const rollbackFailures: string[] = [];
    for (const file of written.reverse()) {
      const target = resolvePatchTarget(root, file.path);
      try {
        // An unknown existedBefore is read from the disk state recorded before the write (audit PA-10): a file
        // that did not exist is removed, not rewritten as an empty file.
        const existed = file.existedBefore ?? priorModes.has(file.path);
        if (!existed && !file.deleted) await fs.rm(target, { force: true });
        else await atomicWrite(root, target, file.beforeContent, priorModes.get(file.path));
      } catch {
        rollbackFailures.push(file.path);
      }
    }
    const reason = error instanceof Error ? error.message : String(error);
    throw new PatchApplyError(
      rollbackFailures.length
        ? `Patch write failed (${reason}); rollback could not restore ${rollbackFailures.join(', ')}. Restore checkpoint ${checkpoint.id}.`
        : `Patch write failed (${reason}); every file was rolled back.`,
      'PATCH_CONFLICT',
      { checkpoint, rolledBack: written.map((file) => file.path), rollbackFailures },
      500,
    );
  }

  return {
    status: 'applied',
    filesChanged: filesToWrite.map((file) => file.path),
    alreadyApplied,
    unifiedDiff: filesToWrite.map((file) => unifiedDiff(file.path, file.beforeContent, file.deleted ? '' : file.afterContent)).join('\n'),
    checkpoint,
    appliedAt: Date.now(),
  };
}

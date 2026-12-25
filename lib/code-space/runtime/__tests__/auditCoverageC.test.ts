// @vitest-environment node
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promises as fsPromises } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type ToolCall } from '@/lib/agent/providers';
import { POST as applyPatchRoute } from '@/app/api/code-space/patches/[patchId]/apply/route';
import { applyPatchFiles, PatchApplyError } from '../patchApply';
import { checkpointDir, createFileCheckpoint, restoreFileCheckpoint, type FileCheckpoint } from '../checkpointManager';
import { getCodeSpaceStore } from '../serverStore';
import { type PendingValidationRecord } from '../pendingValidation';
import { revertPendingChanges } from '../run/validationPhase';
import { writePlanArtifactTool } from '../tools/planTools';
import { type CodeAgentContext } from '../tools/context';
import { type ToolHost } from '../tools/host';
import { type AgentRuntimeEmit } from '../run/schemas';
import { type RuntimeHost } from '../run/host';

// Regression tests for the audit findings marked `fixed (no test yet)` in docs/architecture/audit-log.md:
// PL-2, PA-1, PA-2, PA-3, PA-4, PA-6, PA-7, PA-10 and TM-13. Each test drives the real function or route.

const ENV_KEYS = ['CODE_SPACE_EVENT_STORE_DIR', 'CODE_SPACE_SERVER_STORE_PATH', 'CODOPTIC_STATE_DIR'] as const;
const saved: Record<string, string | undefined> = {};
// The server store and event store are process-wide singletons that read their path once. Clear them per test so
// each test gets its own folders.
const singletons = globalThis as typeof globalThis & { __codeSpaceServerStore?: unknown; __codeSpaceEventStore?: unknown };
// Creating a file in a read-only folder fails only for a non-root user.
const canBlockWrites = process.getuid?.() !== 0;

let scratch: string;
let project: string;

beforeEach(async () => {
  for (const key of ENV_KEYS) saved[key] = process.env[key];
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-audit-c-'));
  project = path.join(scratch, 'project');
  await mkdir(project);
  process.env.CODE_SPACE_EVENT_STORE_DIR = path.join(scratch, 'events');
  process.env.CODE_SPACE_SERVER_STORE_PATH = path.join(scratch, 'store.json');
  process.env.CODOPTIC_STATE_DIR = path.join(scratch, 'state');
  delete singletons.__codeSpaceServerStore;
  delete singletons.__codeSpaceEventStore;
});

afterEach(async () => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  delete singletons.__codeSpaceServerStore;
  delete singletons.__codeSpaceEventStore;
  await chmod(path.join(project, 'ro'), 0o755).catch(() => undefined);
  await rm(scratch, { recursive: true, force: true });
});

const applyRoute = (patchId: string, rootPath: string) =>
  applyPatchRoute(
    new Request(`http://localhost/api/code-space/patches/${patchId}/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ rootPath }),
    }),
    { params: Promise.resolve({ patchId }) },
  );

/** A project with a folder whose files can be read but not written, so the write step of an apply fails. */
async function projectWithUnwritableFolder(): Promise<void> {
  await mkdir(path.join(project, 'ro'));
  await writeFile(path.join(project, 'ro', 'keep.txt'), 'x', 'utf8');
  await chmod(path.join(project, 'ro'), 0o555);
}

const planSections = (validationBody: string) =>
  [
    '## Summary', 'Summary text.', '',
    '## Intent, Scope, and Non-Goals', 'Scope.', '',
    '## Repository Evidence Reviewed', 'Read a.ts.', '',
    '## Implementation Milestones', 'One milestone.', '',
    '## New Implementations', 'None.', '',
    '## File-Level Change Plan', 'Change a.ts.', '',
    '## Acceptance', '- a.ts holds the change.', '',
    '## Validation Plan', validationBody, '',
  ].join('\n');

function recordPlan(input: Record<string, unknown>, read: string[] = []): string | undefined {
  const ctx = { readFiles: new Set(read) } as unknown as CodeAgentContext;
  writePlanArtifactTool({} as ToolHost, { id: 'call-1', name: 'write_plan_artifact', input } as ToolCall, ctx);
  return ctx.planArtifactRequest?.status;
}

describe('PL-2: a plan is marked ready only with inspected files and a named validation command', () => {
  // Positive case: a plan with inspected files and a named command still becomes ready, so the gate does not block good plans.
  it('PL-2: a plan that reads files and names a command is ready', () => {
    expect(
      recordPlan({ planMarkdown: planSections('Run `npx vitest run a.test.ts`.'), inspectedFiles: ['a.ts'], validationCommands: ['npx vitest run a.test.ts'], status: 'ready' }),
    ).toBe('ready');
  });

  // The commands come from the field, not from tool names in the prose (keyword-gate audit #6).
  it('takes the commands from validationCommands, whatever the prose says', () => {
    expect(recordPlan({ planMarkdown: planSections("Run the project's own test script."), inspectedFiles: ['a.ts'], validationCommands: ['./run-tests'] })).toBe('ready');
    expect(recordPlan({ planMarkdown: planSections('Open the node list page and check the Go button.'), inspectedFiles: ['a.ts'] })).toBe('needs_review');
  });

  // Bug: a Validation Plan with no runnable command still reached "ready".
  it('PL-2: a plan whose Validation Plan names no command is recorded for review, not ready', () => {
    expect(
      recordPlan({ planMarkdown: planSections('Look over the diff by hand.'), inspectedFiles: ['a.ts'], validationCommands: [], status: 'ready' }),
    ).toBe('needs_review');
  });

  // Bug: a plan written before any file was read reached "ready".
  it('PL-2: a plan that names no inspected files is recorded for review, not ready', () => {
    expect(
      recordPlan({ planMarkdown: planSections('Run `npx vitest run a.test.ts`.'), inspectedFiles: [], status: 'ready' }),
    ).toBe('needs_review');
  });
});

describe('a plan that leaves inspectedFiles out is judged by the files the run read (probe P09: the plan was written twice)', () => {
  // Pilot P09: the first call omitted inspectedFiles, was recorded "for review", and the agent wrote the whole plan again. The run
  // already knows which files it read, so an omitted list is filled from that, and an explicit empty list still means none.
  it('is ready when files were read and the list is omitted', () => {
    expect(recordPlan({ planMarkdown: planSections('Run `npx vitest run a.test.ts`.'), validationCommands: ['npx vitest run a.test.ts'] }, ['a.ts', 'b.ts'])).toBe('ready');
  });
  it('is not ready when nothing was read, however the list is given', () => {
    expect(recordPlan({ planMarkdown: planSections('Run `npx vitest run a.test.ts`.') }, [])).toBe('needs_review');
  });
  it('an explicit empty list stays "not ready" even after reads', () => {
    expect(recordPlan({ planMarkdown: planSections('Run `npx vitest run a.test.ts`.'), inspectedFiles: [] }, ['a.ts'])).toBe('needs_review');
  });
});

describe('PA-1: applies to the same project root are serialised', () => {
  // Bug: two applies read the same file before either wrote, so both reported success and the second overwrote the first.
  it('PA-1: two applies to the same file are serialised, so the second sees the first result', async () => {
    await writeFile(path.join(project, 'file.txt'), 'a', 'utf8');
    const first = applyPatchFiles({
      root: project, projectId: 'p', patchId: 'pa1-first',
      files: [{ path: 'file.txt', beforeContent: 'a', afterContent: 'b' }],
    });
    const second = applyPatchFiles({
      root: project, projectId: 'p', patchId: 'pa1-second',
      files: [{ path: 'file.txt', beforeContent: 'a', afterContent: 'c' }],
    });

    const [firstResult, secondResult] = await Promise.allSettled([first, second]);
    expect(firstResult.status).toBe('fulfilled');
    expect(secondResult.status).toBe('rejected');
    expect((secondResult as PromiseRejectedResult).reason).toMatchObject({ code: 'PATCH_CONFLICT' });
    expect(await readFile(path.join(project, 'file.txt'), 'utf8')).toBe('b');
  });
});

describe('PA-2: the apply route refuses a rejected patch', () => {
  // Bug: the apply route never read `status`, so a patch the user rejected could still be written to disk.
  it('PA-2: a rejected patch returns 409 and leaves the file alone', async () => {
    await writeFile(path.join(project, 'file.txt'), 'a', 'utf8');
    await getCodeSpaceStore().upsert('patches', {
      id: 'pa2-rejected', projectId: 'p1', runId: 'r1', status: 'rejected',
      files: [{ path: 'file.txt', beforeContent: 'a', afterContent: 'b' }],
    } as never);

    const response = await applyRoute('pa2-rejected', project);
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/rejected/);
    expect(await readFile(path.join(project, 'file.txt'), 'utf8')).toBe('a');
  });
});

describe('PA-3: a checkpoint restore keeps a snapshot of what it overwrites', () => {
  // Bug: restore overwrote the current content with no snapshot, so edits made after the checkpoint were lost.
  it('PA-3: a restore first snapshots the current files so the restore can be undone', async () => {
    await writeFile(path.join(project, 'file.txt'), 'original', 'utf8');
    const checkpoint = await createFileCheckpoint({ projectId: 'p1', projectRoot: project, reason: 'before patch', files: ['file.txt'] });
    await writeFile(path.join(project, 'file.txt'), 'edited after the checkpoint', 'utf8');

    await restoreFileCheckpoint(project, checkpoint);
    expect(await readFile(path.join(project, 'file.txt'), 'utf8')).toBe('original');

    const names = (await readdir(checkpointDir())).filter((name) => name.endsWith('.json'));
    const snapshots = await Promise.all(
      names.map(async (name) => JSON.parse(await readFile(path.join(checkpointDir(), name), 'utf8')) as FileCheckpoint),
    );
    expect(snapshots.some((snap) => snap.reason === `before restoring ${checkpoint.id}` && snap.files[0]?.content === 'edited after the checkpoint')).toBe(true);
  });

  // Bug: when the pre-restore snapshot could not be written, the restore still overwrote the files.
  it('PA-3: a restore stops, and changes nothing, when the pre-restore snapshot cannot be written', async () => {
    await writeFile(path.join(project, 'file.txt'), 'original', 'utf8');
    const checkpoint = await createFileCheckpoint({ projectId: 'p1', projectRoot: project, reason: 'before patch', files: ['file.txt'] });
    await writeFile(path.join(project, 'file.txt'), 'edited after the checkpoint', 'utf8');
    // Make the snapshot folder unusable: a plain file sits where the folder must be.
    const blockedState = path.join(scratch, 'blocked-state');
    await mkdir(blockedState);
    await writeFile(path.join(blockedState, '_checkpoints'), 'not a folder', 'utf8');
    process.env.CODOPTIC_STATE_DIR = blockedState;

    await expect(restoreFileCheckpoint(project, checkpoint)).rejects.toThrow();
    expect(await readFile(path.join(project, 'file.txt'), 'utf8')).toBe('edited after the checkpoint');
  });
});

describe('PA-4: a revert runs the writable-target check', () => {
  // Bug: the revert path wrote straight through a symlink, so a file that now points outside the project was overwritten.
  it('PA-4: a revert refuses to write through a symlink and reports the file as failed', async () => {
    const outside = path.join(scratch, 'outside.txt');
    await writeFile(outside, 'outside original', 'utf8');
    await symlink(outside, path.join(project, 'link.txt'));
    const record = {
      runId: 'run-pa4', sessionId: 's', projectRoot: project, projectName: 'p', prompt: 'x', instructionPaths: [],
      isGit: false, unifiedDiff: '', createdAt: 1,
      files: [{ path: 'link.txt', beforeContent: 'restored', afterContent: 'changed', deleted: false, existedBefore: true }],
    } as PendingValidationRecord;
    const events: Array<{ type: string; payload: unknown }> = [];

    await revertPendingChanges({} as RuntimeHost, record, (() => undefined) as unknown as AgentRuntimeEmit, async (type, payload) => {
      events.push({ type, payload });
    });

    expect(await readFile(outside, 'utf8')).toBe('outside original');
    expect(events).toContainEqual({ type: 'file.revert.failed', payload: expect.objectContaining({ path: 'link.txt' }) });
  });
});

describe('QA2 F7: a revert replaces the file in one step and keeps its mode', () => {
  it('writes through a temporary file and a rename, and an executable script stays executable', async () => {
    const script = path.join(project, 'run.sh');
    await writeFile(script, '#!/bin/sh\necho changed\n', 'utf8');
    await chmod(script, 0o755);
    const record = {
      runId: 'run-f7', sessionId: 's', projectRoot: project, projectName: 'p', prompt: 'x', instructionPaths: [],
      isGit: false, unifiedDiff: '', createdAt: 1,
      files: [{ path: 'run.sh', beforeContent: '#!/bin/sh\necho original\n', afterContent: '#!/bin/sh\necho changed\n', deleted: false, existedBefore: true }],
    } as PendingValidationRecord;
    const rename = vi.spyOn(fsPromises, 'rename');
    try {
      await revertPendingChanges({} as RuntimeHost, record, (() => undefined) as unknown as AgentRuntimeEmit, async () => undefined);
      expect(rename.mock.calls.some(([, to]) => String(to) === script)).toBe(true);
    } finally {
      rename.mockRestore();
    }
    expect(await readFile(script, 'utf8')).toBe('#!/bin/sh\necho original\n');
    expect((await stat(script)).mode & 0o777).toBe(0o755);
    expect((await readdir(project)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });
});

describe('PA-6 and PA-10: rollback restores what was there before the failed apply', () => {
  // Bug: a file deleted by an apply came back without its executable bit when the apply was rolled back.
  it.skipIf(!canBlockWrites)('PA-6: the mode of a deleted file is restored on rollback', async () => {
    const script = '#!/bin/sh\necho hi\n';
    await writeFile(path.join(project, 'gone.sh'), script, 'utf8');
    await chmod(path.join(project, 'gone.sh'), 0o755);
    await projectWithUnwritableFolder();

    await expect(
      applyPatchFiles({
        root: project, projectId: 'p', patchId: 'pa6',
        files: [
          { path: 'gone.sh', beforeContent: script, afterContent: '', deleted: true, existedBefore: true },
          { path: 'ro/keep.txt', beforeContent: 'x', afterContent: 'y', existedBefore: true },
        ],
      }),
    ).rejects.toMatchObject({ code: 'PATCH_CONFLICT', status: 500, message: expect.stringContaining('every file was rolled back') });

    expect(await readFile(path.join(project, 'gone.sh'), 'utf8')).toBe(script);
    expect((await stat(path.join(project, 'gone.sh'))).mode & 0o777).toBe(0o755);
  });

  // Bug: a new file with no recorded existedBefore was rolled back to an empty file instead of being removed.
  it.skipIf(!canBlockWrites)('PA-10: a new file is removed on rollback when existedBefore is not recorded', async () => {
    await projectWithUnwritableFolder();

    await expect(
      applyPatchFiles({
        root: project, projectId: 'p', patchId: 'pa10',
        files: [
          { path: 'new.txt', beforeContent: '', afterContent: 'hello' },
          { path: 'ro/keep.txt', beforeContent: 'x', afterContent: 'y', existedBefore: true },
        ],
      }),
    ).rejects.toBeInstanceOf(PatchApplyError);

    await expect(stat(path.join(project, 'new.txt'))).rejects.toMatchObject({ code: 'ENOENT' });
  });
});

describe('PA-7: the apply route saves the apply checkpoint to the store', () => {
  // Bug: the checkpoint was only emitted as an event, so the store had no rewind point for the applied patch.
  it('PA-7: an applied patch has its checkpoint in the checkpoint store', async () => {
    await writeFile(path.join(project, 'file.txt'), 'a', 'utf8');
    await getCodeSpaceStore().upsert('patches', {
      id: 'pa7', projectId: 'p1', runId: 'r7', status: 'pending',
      files: [{ path: 'file.txt', beforeContent: 'a', afterContent: 'b' }],
    } as never);

    const response = await applyRoute('pa7', project);
    expect(response.status).toBe(200);
    const body = await response.json();
    const stored = (await getCodeSpaceStore().read()).checkpoints.find((item) => item.id === body.result.checkpoint.id);
    expect(stored).toMatchObject({ projectId: 'p1', runId: 'r7', reason: 'before applying pa7' });
  });
});

describe('TM-13: the SIGKILL escalation outlives the shell', () => {
  // Bug: the escalation was cleared when the shell's output closed, so a child that ignored SIGTERM and held no pipes survived.
  it('TM-13: a child that ignores SIGTERM is SIGKILLed after the shell has exited', async () => {
    const { TerminalRunner } = await import('../terminalRunner');
    // The shell is replaced by a sleep that dies on SIGTERM. A background sleep in the same group ignores SIGTERM
    // and has its output sent to /dev/null, so it holds no pipe the runner waits on.
    const script = `(trap '' TERM; exec sleep 60) </dev/null >/dev/null 2>&1 & echo $! > pid.txt; exec sleep 60`;
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    let pid: number | undefined;
    try {
      await new TerminalRunner().run(
        { kind: 'test', command: 'sh', args: ['-c', script], cwd: project, reason: 'TM-13 escalation', timeoutMs: 1_000 },
        project,
        undefined,
        { allowRisky: true, sandbox: false },
      );
      pid = Number((await readFile(path.join(project, 'pid.txt'), 'utf8')).trim());
      expect(Number.isInteger(pid)).toBe(true);

      const deadline = Date.now() + 10_000;
      while (alive(pid!) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100));
      expect(alive(pid!)).toBe(false);
    } finally {
      if (pid !== undefined && alive(pid)) process.kill(pid, 'SIGKILL');
    }
  }, 20_000);
});

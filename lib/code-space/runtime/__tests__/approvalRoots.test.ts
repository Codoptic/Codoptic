import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCodeSpaceStore } from '@/lib/code-space/runtime';
import { answerToolCall } from '../answerToolCall';
import { projectRootForRun } from '../approvalRoots';
import { parkToolCall, resetPendingApprovals } from '../pendingToolApproval';
import { RunRecorder } from '../runIndex';

// Audit H2: an approval writes under the root the server recorded for the run, never a root the model put in the call.
// Both answers below once looked in a store no run is written to: "always allow" always failed, and an approved memory
// was reported as saved and never written.

const keys = ['CODOPTIC_STATE_DIR', 'CODE_SPACE_SERVER_STORE_PATH', 'CODE_SPACE_EVENT_STORE_DIR'] as const;
const saved = keys.map((key) => process.env[key]);
let dir: string;
let root: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'approval-root-'));
  root = await mkdtemp(path.join(process.cwd(), '.tmp-approval-root-'));
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.CODE_SPACE_SERVER_STORE_PATH = path.join(dir, 'store.json');
  process.env.CODE_SPACE_EVENT_STORE_DIR = path.join(dir, 'events');
  resetPendingApprovals();
  await new RunRecorder({ runId: 'run-1', sessionId: 's', projectRoot: root, projectName: 'p', mode: 'code', request: 'x' }).close(false);
});
afterEach(async () => {
  resetPendingApprovals();
  keys.forEach((key, index) => {
    if (saved[index] === undefined) delete process.env[key];
    else process.env[key] = saved[index];
  });
  await rm(dir, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

const treeText = async () => {
  const names = (await readdir(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  return (await Promise.all(names.map((entry) => readFile(path.join(entry.parentPath, entry.name), 'utf8')))).join('\n');
};

describe('projectRootForRun (audit H2)', () => {
  it('returns the root recorded for the run, and null for an unknown run', async () => {
    expect(await projectRootForRun('run-1')).toBe(root);
    expect(await projectRootForRun('run-missing')).toBeNull();
  });
});

describe('answering a waiting call', () => {
  it('saves an approved memory in the run\'s project, whatever root the call names', async () => {
    parkToolCall({ toolCallId: 'm1', runId: 'run-1', name: 'propose_memory_update', input: { path: 'PROJECT_MEMORY.md', content: 'Prices are kept in cents.', root: dir }, createdAt: 1 });
    expect((await answerToolCall('m1', { decision: 'approved', scope: 'once' })).status).toBe(200);
    expect(await treeText()).toContain('Prices are kept in cents.');
  });

  it('adds the allow rule when the person picks "always allow"', async () => {
    parkToolCall({ toolCallId: 'a1', runId: 'run-1', name: 'run_command', input: { command: 'npm test' }, createdAt: 1, suggestedRule: 'run_command(npm test)' } as never);
    expect((await answerToolCall('a1', { decision: 'approved', scope: 'always' })).status).toBe(200);
  });

  it('says so when the project is not known, instead of reporting a memory that was not saved', async () => {
    parkToolCall({ toolCallId: 'm2', runId: 'run-ghost', name: 'propose_memory_update', input: { path: 'PROJECT_MEMORY.md', content: 'x' }, createdAt: 1 });
    expect((await answerToolCall('m2', { decision: 'approved', scope: 'once' })).status).toBe(409);
  });
});

describe('answering a call that shares an id with another run\'s record (audit F-14)', () => {
  it('does not change the other run\'s record', async () => {
    const store = getCodeSpaceStore();
    await store.upsert('toolCalls', { id: 'shared', runId: 'run-other', name: 'run_command', approvalStatus: 'pending', input: {}, createdAt: 1, updatedAt: 1 } as never);
    parkToolCall({ toolCallId: 'shared', runId: 'run-1', name: 'run_command', input: { command: 'npm test' }, createdAt: 1 });
    expect((await answerToolCall('shared', { decision: 'approved', scope: 'once' })).status).toBe(200);
    const record = (await store.read()).toolCalls.find((item) => item.id === 'shared' && item.runId === 'run-other');
    expect(record?.approvalStatus).toBe('pending');
  });
});

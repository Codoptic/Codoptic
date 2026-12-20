// @vitest-environment node
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { decideShellCommand } from '../shell/policy';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { helperCreatedPaths } from '../tools/terminalTools';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';

// G1 finding (rename-everywhere): a test-writer helper runs below full access, so its `rm -rf` of its own scratch
// folder under .agent/tests/ parked for an approval that nobody in a headless run could give, and the run hung until
// the harness gave up. A helper may delete inside the folders it is allowed to write, and nowhere else.

const ROOT = '/work/project';
const ALLOWED = ['.agent/tests/'];
const verdict = (line: string, deletableUnder: string[] | null = ALLOWED) => decideShellCommand(line, { root: ROOT, ...(deletableUnder ? { deletableUnder } : {}) }).verdict;

describe('recursive delete inside a helper write area', () => {
  it('allows a delete strictly inside an allowed folder', () => {
    expect(verdict('rm -rf .agent/tests/run-1')).toBe('allow');
    expect(verdict('rm -rf .agent/tests/run-1/old.test.mjs .agent/tests/run-1/tmp')).toBe('allow');
    expect(verdict('rm -r -f .agent/tests/run-1/')).toBe('allow');
    expect(verdict('mkdir -p .agent/tests/run-1 && rm -rf .agent/tests/run-1/sub')).toBe('allow');
  });

  // G1 on 49d5d49 (rename-everywhere#2, feature-json-format#5): the helper removed one scratch file, not a folder.
  it('allows removing a single file inside an allowed folder, with or without -f', () => {
    expect(verdict('rm -f .agent/tests/run-1/test-rename.mjs')).toBe('allow');
    expect(verdict('rm .agent/tests/run-1/test-rename.mjs')).toBe('allow');
    expect(verdict('rm -fv .agent/tests/run-1/a.mjs .agent/tests/run-1/b.mjs')).toBe('allow');
    expect(verdict('rm -f -- .agent/tests/run-1/a.mjs')).toBe('allow');
  });

  it('asks for a single-file delete that leaves the allowed folder', () => {
    expect(verdict('rm -f src/index.mjs')).toBe('ask');
    expect(verdict('rm -f .agent/tests')).toBe('ask');
    expect(verdict('rm -f .agent/tests/run-1/a.mjs src/a.mjs')).toBe('ask');
    expect(verdict('rm -f .agent/tests/run-1/../../src/a.mjs')).toBe('ask');
    expect(verdict('rm -f .agent/tests/*.mjs')).toBe('ask');
    expect(verdict('rm -f .agent/tests/run-1/a.mjs', null)).toBe('ask');
  });

  it('still asks for anything else', () => {
    expect(verdict('rm -rf .agent/tests/run-1', null)).toBe('ask'); // no helper write area: the existing rule
    expect(verdict('rm -rf .agent/tests')).toBe('ask'); // the whole allowed folder, not a place inside it
    expect(verdict('rm -rf .agent/tests/')).toBe('ask');
    expect(verdict('rm -rf src')).toBe('ask');
    expect(verdict('rm -rf .agent/tests/run-1 src')).toBe('ask'); // one target outside
    expect(verdict('rm -rf .agent/tests/run-1/../../src')).toBe('ask'); // climbs out
    expect(verdict('rm -rf .agent/tests/$RUN')).toBe('ask'); // cannot be checked
    expect(verdict('rm -rf .agent/tests/$(date)')).toBe('ask');
    expect(verdict('rm -rf ~/.agent/tests/run-1')).not.toBe('allow'); // refused outright
    expect(verdict('rm -rf /work/project/.agent/tests-other/run-1')).not.toBe('allow'); // a sibling that shares a prefix
  });

  it('never lifts a deny', () => {
    expect(verdict('rm -rf /')).toBe('deny');
    expect(verdict('rm -rf ~')).toBe('deny');
  });
});

describe('through run_command in a helper context', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(process.cwd(), '.tmp-scratch-delete-'));
    await mkdir(path.join(root, '.agent', 'tests', 'run-1'), { recursive: true });
    await writeFile(path.join(root, '.agent', 'tests', 'run-1', 't.mjs'), 'x\n');
    await mkdir(path.join(root, 'src'), { recursive: true });
    await writeFile(path.join(root, 'src', 'keep.mjs'), 'keep\n');
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });
  const ctx = (): CodeAgentContext =>
    ({
      root, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', writeAllowlist: ['.agent/tests/'], emit: () => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(),
      checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
    }) as unknown as CodeAgentContext;
  // The helper wrote t.mjs through its edit tool, so the ledger knows it created the file.
  const helperCtx = (): CodeAgentContext => {
    const base = ctx();
    base.ledger.set('.agent/tests/run-1/t.mjs', { beforeContent: '', afterContent: 'x\n', deleted: false, existedBefore: false } as never);
    return base;
  };
  const run = (command: string) => new ToolExecutor().execute({ id: 'c', name: 'run_command', input: { command } } as ToolCall, helperCtx());
  const exists = (rel: string) => stat(path.join(root, rel)).then(() => true, () => false);

  it('removes the helper scratch folder without parking', async () => {
    const result = await run('rm -rf .agent/tests/run-1');
    expect(result.isError, result.content).toBeFalsy();
    expect(await exists('.agent/tests/run-1')).toBe(false);
  });

  it('leaves everything outside the write area alone', async () => {
    await run('rm -rf .agent/tests/run-1');
    expect(await exists('src/keep.mjs')).toBe(true);
  });
});

describe('a helper deletes only what it created (QA F11)', () => {
  const created = new Set(['.agent/tests/run-1', '.agent/tests/run-1/t.mjs']);
  const judged = (line: string, createdPaths: Set<string> | null = created) => decideShellCommand(line, { root: ROOT, deletableUnder: ALLOWED, ...(createdPaths ? { createdPaths } : {}) }).verdict;

  it('allows a file or folder the helper created', () => {
    expect(judged('rm -rf .agent/tests/run-1')).toBe('allow');
    expect(judged('rm .agent/tests/run-1/t.mjs')).toBe('allow');
  });
  it('asks for a file or folder it did not create, even inside its own write area', () => {
    expect(judged('rm -rf .agent/tests/tracked-dir')).toBe('ask');
    expect(judged('rm -f .agent/tests/tracked.mjs')).toBe('ask');
    expect(judged('rm -rf .agent/tests/run-1 .agent/tests/tracked-dir')).toBe('ask');
  });
  it('without a created list the old rule holds, for callers that have none', () => {
    expect(judged('rm -rf .agent/tests/tracked-dir', null)).toBe('allow');
  });
});

describe('helperCreatedPaths', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(path.join(process.cwd(), '.tmp-created-paths-'));
    await mkdir(path.join(root, '.agent', 'tests', 'mine'), { recursive: true });
    await mkdir(path.join(root, '.agent', 'tests', 'mixed'), { recursive: true });
    await mkdir(path.join(root, '.agent', 'tests', 'theirs'), { recursive: true });
    await writeFile(path.join(root, '.agent', 'tests', 'mine', 'a.mjs'), 'a\n');
    await writeFile(path.join(root, '.agent', 'tests', 'mixed', 'b.mjs'), 'b\n');
    await writeFile(path.join(root, '.agent', 'tests', 'mixed', 'old.mjs'), 'old\n');
    await writeFile(path.join(root, '.agent', 'tests', 'theirs', 'c.mjs'), 'c\n');
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('lists created files, and a folder only when everything in it was created', async () => {
    const ledger = new Map<string, unknown>([
      ['.agent/tests/mine/a.mjs', { beforeContent: '', afterContent: 'a\n', deleted: false, existedBefore: false }],
      ['.agent/tests/mixed/b.mjs', { beforeContent: '', afterContent: 'b\n', deleted: false, existedBefore: false }],
      ['.agent/tests/theirs/c.mjs', { beforeContent: 'c\n', afterContent: 'c2\n', deleted: false, existedBefore: true }],
    ]);
    const paths = await helperCreatedPaths({ root, writeAllowlist: ['.agent/tests/'], ledger } as unknown as CodeAgentContext);
    expect(paths.has('.agent/tests/mine/a.mjs')).toBe(true);
    expect(paths.has('.agent/tests/mine')).toBe(true);
    expect(paths.has('.agent/tests/mixed/b.mjs')).toBe(true);
    expect(paths.has('.agent/tests/mixed')).toBe(false); // old.mjs was there before
    expect(paths.has('.agent/tests/mixed/old.mjs')).toBe(false);
    expect(paths.has('.agent/tests/theirs/c.mjs')).toBe(false); // edited, not created
    expect(paths.has('.agent/tests/theirs')).toBe(false);
    expect(paths.has('.agent/tests')).toBe(false); // never the allowed folder itself
  });
});

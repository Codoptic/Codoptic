import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import type { AutonomyLevel } from '@/lib/code-space/domain';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { isAgentScratchPath, looksLikeScratchFile, removeScratchFiles } from '../agentScratch';
import { buildCodeSystemPrompt } from '../codeAgentLoop';

// Live check, 20 Dec 2026: asked to add subtract() to math.ts, the agent created verify-subtract.ts at the project
// root, it was applied as a project change, and it stayed in the repository after the run.

let tmpDir: string;

beforeEach(async () => {
  // Inside the repo: the edit tools refuse writes under /var (temp folders on macOS).
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-scratch-'));
});

afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

function makeContext(events: AgentSSEEvent[], userRequest: string, autonomy: AutonomyLevel = 'full_access_local'): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-scratch',
    projectId: 'proj-scratch',
    sessionId: 'sess-scratch',
    autonomy,
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    userRequest,
    scratchFiles: new Set(),
  };
}

const createFiles = (files: Array<{ path: string; content: string }>): ToolCall => ({
  id: 'create_files-1',
  name: 'create_files',
  input: { files: files.map((file) => ({ ...file, reason: 'check' })) },
});

const exists = (relative: string) => stat(path.join(tmpDir, relative)).then(() => true, () => false);

describe('looksLikeScratchFile', () => {
  it('flags throwaway scripts at the root, and only scratch, tmp and temp names deeper down', () => {
    for (const file of ['verify-subtract.ts', 'check_api.py', 'scratch.js', 'tmp-repro.mjs', 'try-parse.ts', 'debug.js', 'sanity.sh', 'foo.scratch.ts', 'src/tmp-check.ts', 'lib/scratch.py', 'src/parse-temp.ts']) {
      expect(looksLikeScratchFile(file), file).toBe(true);
    }
  });

  it('leaves real modules, tests, scripts, non-code files and agent folders alone', () => {
    for (const file of ['src/auth/verify.ts', 'lib/debug.ts', 'src/check-permissions.ts', 'checkout.ts', 'template.ts', 'tests/verify-subtract.test.ts', 'scripts/check-env.ts', '__tests__/try.ts', 'verify-notes.md', '.agent/scratch/verify.ts', '.agent/tests/run/verify.ts']) {
      expect(looksLikeScratchFile(file), file).toBe(false);
    }
  });

  it('never flags a file the person named in the request', () => {
    expect(looksLikeScratchFile('verify-email.ts', 'Create verify-email.ts that exports verifyEmail()')).toBe(false);
    expect(looksLikeScratchFile('verify-email.ts', 'Add email verification')).toBe(true);
  });
});

describe('create_files and throwaway checks', () => {
  it('refuses a scratch script in the project tree, writes nothing, and says where it goes', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'Add an exported subtract(a, b) function to math.ts, next to add.');
    const result = await new ToolExecutor().execute(createFiles([{ path: 'verify-subtract.ts', content: "import { subtract } from './math';\nconsole.log(subtract(7, 3));\n" }]), ctx);
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/throwaway check/);
    expect(result.content).toContain('.agent/scratch/verify-subtract.ts');
    expect(await exists('verify-subtract.ts')).toBe(false);
    expect(events.some((event) => event.type === 'file_applied')).toBe(false);
  });

  it('writes a check under .agent/scratch/ to disk without making it a project change, and the run deletes it', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'Add an exported subtract(a, b) function to math.ts, next to add.');
    const result = await new ToolExecutor().execute(createFiles([{ path: '.agent/scratch/verify-subtract.ts', content: 'console.log(4);\n' }]), ctx);
    expect(result.isError).not.toBe(true);
    expect(await readFile(path.join(tmpDir, '.agent/scratch/verify-subtract.ts'), 'utf8')).toBe('console.log(4);\n');
    expect(ctx.ledger.size).toBe(0);
    expect(events.some((event) => event.type === 'file_applied')).toBe(false);
    expect([...ctx.scratchFiles!]).toEqual(['.agent/scratch/verify-subtract.ts']);

    await removeScratchFiles(tmpDir, ctx.scratchFiles!);
    expect(await exists('.agent/scratch')).toBe(false);
    expect(await exists('.agent')).toBe(false);
  });

  it('writes a scratch check even under suggest-only, instead of proposing it for review', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'Check whether add() handles negatives.', 'suggest_only');
    const result = await new ToolExecutor().execute(createFiles([{ path: '.agent/scratch/neg.mjs', content: 'console.log(1);\n' }]), ctx);
    expect(result.isError).not.toBe(true);
    expect(await exists('.agent/scratch/neg.mjs')).toBe(true);
    expect(ctx.proposedFiles.size).toBe(0);
  });

  it('keeps a scratch-like file the agent writes again after the notice: the name is a hint, not a rule', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'Add a debug panel to the app.');
    const executor = new ToolExecutor();
    const file = [{ path: 'debug-panel.ts', content: 'export const debugPanel = () => null;\n' }];
    expect((await executor.execute(createFiles(file), ctx)).content).toMatch(/write it again to the same path and it is kept/);
    expect(await exists('debug-panel.ts')).toBe(false);
    const again = await executor.execute(createFiles(file), ctx);
    expect(again.isError).not.toBe(true);
    expect(ctx.ledger.has('debug-panel.ts')).toBe(true);
  });

  it('still creates a scratch-like file the person asked for by name, as a normal change', async () => {
    const events: AgentSSEEvent[] = [];
    const ctx = makeContext(events, 'Create verify-email.ts that exports verifyEmail().');
    const result = await new ToolExecutor().execute(createFiles([{ path: 'verify-email.ts', content: 'export const verifyEmail = (s: string) => s.includes("@");\n' }]), ctx);
    expect(result.isError).not.toBe(true);
    expect(ctx.ledger.has('verify-email.ts')).toBe(true);
    expect(events.some((event) => event.type === 'file_applied')).toBe(true);
  });
});

describe('removeScratchFiles', () => {
  it("deletes only this run's scratch files, keeps another run's and anything outside the folder", async () => {
    await mkdir(path.join(tmpDir, '.agent/scratch/sub'), { recursive: true });
    await writeFile(path.join(tmpDir, '.agent/scratch/sub/mine.ts'), 'x');
    await writeFile(path.join(tmpDir, '.agent/scratch/theirs.ts'), 'y');
    await writeFile(path.join(tmpDir, 'keep.ts'), 'z');
    await removeScratchFiles(tmpDir, ['.agent/scratch/sub/mine.ts', 'keep.ts', '.agent/scratch/../../keep.ts']);
    expect(await exists('.agent/scratch/sub')).toBe(false);
    expect(await exists('.agent/scratch/theirs.ts')).toBe(true);
    expect(await exists('keep.ts')).toBe(true);
  });

  it('recognises the scratch folder only at the project root', () => {
    expect(isAgentScratchPath('.agent/scratch/a.ts')).toBe(true);
    expect(isAgentScratchPath('./.agent/scratch/a.ts')).toBe(true);
    expect(isAgentScratchPath('src/.agent/scratch/a.ts')).toBe(false);
    expect(isAgentScratchPath('.agent/scratchpad.ts')).toBe(false);
  });
});

describe('prompt', () => {
  it('tells Code mode where throwaway checks go, without a run-specific path (the prompt stays cacheable)', () => {
    const prompt = buildCodeSystemPrompt('demo', []);
    expect(prompt).toMatch(/throwaway check .* goes under \.agent\/scratch\//);
    expect(prompt).not.toMatch(/run-scratch/);
  });
});

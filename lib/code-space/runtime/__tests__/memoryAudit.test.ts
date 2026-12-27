import { mkdtemp, rm, symlink, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { buildWorkState, estimateThreadTokens, fitThreadToBudget } from '../compactionEngine';
import { allocateContextBudget, learnContextWindow, resetLearnedContextWindows } from '../contextWindowManager';
import { applyMemoryProposal } from '../memoryManager';
import { savePausedPlanThread, takePausedPlanThread } from '../planThreadStore';

const dirs: string[] = [];
async function tempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'memory-audit-'));
  dirs.push(dir);
  return dir;
}

// Plan threads are looked for in the project here, where they are by default.
beforeEach(() => void delete process.env.CODE_SPACE_PLAN_THREAD_DIR);

afterEach(async () => {
  resetLearnedContextWindows();
  delete process.env.CODE_SPACE_PLAN_THREAD_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true });
});

describe('compaction (audit pass 1, memory)', () => {
  it('clips a large payload nested in a tool call input, which the estimate counts', () => {
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'create the files' },
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: '1', name: 'create_files', input: { files: [{ path: 'a.ts', content: 'z'.repeat(80_000) }] } }],
      },
    ] as ChatMessage[];
    expect(estimateThreadTokens(messages)).toBeGreaterThan(20_000);
    expect(fitThreadToBudget(messages, 2_000)).toBe(true);
    expect(estimateThreadTokens(messages)).toBeLessThanOrEqual(2_000);
  });

  it('keeps the latest request in full, not the 400-character copy', () => {
    const latest = `LATEST REQUEST ${'y'.repeat(3_000)}`;
    const messages = [
      { role: 'user', content: 'first request' },
      { role: 'assistant', content: 'ok' },
      ...Array.from({ length: 8 }, (_, index) => [
        { role: 'user', content: `older ${index} ${'x'.repeat(500)}` },
        { role: 'assistant', content: 'noted' },
      ]).flat(),
      { role: 'user', content: latest },
      { role: 'assistant', content: 'done' },
    ] as ChatMessage[];
    const state = buildWorkState(messages);
    const last = state.userMessages[state.userMessages.length - 1]!;
    expect(last).toContain('LATEST REQUEST');
    expect(last.length).toBeGreaterThan(2_000);
  });

  it('does not drop a real request that merely starts with "Steering" or "Todo board"', () => {
    const messages = [
      { role: 'user', content: 'first' },
      { role: 'user', content: 'Steering the agent towards a faster build, please' },
      { role: 'assistant', content: 'ok' },
    ] as ChatMessage[];
    expect(buildWorkState(messages).userMessages.join('\n')).toContain('Steering the agent');
  });
});

describe('context budget on a small window (audit pass 1, memory)', () => {
  it('fits an 8k window instead of overflowing with the smallest old tier', () => {
    learnContextWindow('tiny-model', new Error('maximum context length is 8192 tokens'));
    const budget = allocateContextBudget('tiny-model');
    expect(budget.maxFiles).toBe(2);
    expect(budget.maxCharsPerFile).toBe(800);
  });
});

describe('memory writes (audit pass 1, memory)', () => {
  it('refuses to create folders through a symlink that leads outside the project', async () => {
    const project = await tempDir();
    const outside = await tempDir();
    await symlink(outside, path.join(project, 'memories'));
    await expect(applyMemoryProposal(project, { path: 'memories/sub/note.md', content: 'x' })).rejects.toThrow(/outside the project/);
    await expect(stat(path.join(outside, 'sub'))).rejects.toThrow();
  });
});

describe('paused plan threads (audit pass 1, memory)', () => {
  const thread = (root: string) => ({
    sessionId: 'session-a',
    prompt: 'add a flag',
    messages: [{ role: 'user', content: 'add a flag' }] as ChatMessage[],
    savedAt: Date.now(),
    root,
  });

  it('is private to the user and not resumed in another project (audit PL-4)', async () => {
    const one = await tempDir();
    const two = await tempDir();
    await savePausedPlanThread({ ...thread(one), root: one });
    // The thread sits inside its project, in an owner-only file.
    const file = path.join(one, '.agent', 'plan-threads', 'session-a.json');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await takePausedPlanThread('session-a', 'add a flag', two)).toBeNull();
    expect((await takePausedPlanThread('session-a', 'add a flag', one))?.prompt).toBe('add a flag');
  });
});

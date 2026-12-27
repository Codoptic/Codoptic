import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CodeAgentContext } from '../tools/context';
import { tellPersonTool } from '../loopJournal/tellPerson';

const pushed = vi.hoisted(() => ({ alerts: [] as Array<{ event: string; note?: string; urgent?: boolean }> }));
vi.mock('@/lib/remote/push', () => ({ pushAlert: async (alert: { event: string; note?: string; urgent?: boolean }) => void pushed.alerts.push(alert) }));
vi.mock('@/lib/code-space/runtime/runIndex', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/code-space/runtime/runIndex')>();
  return {
    ...original,
    readRunRecord: async (runId: string) => (runId === 'run-tell'
      ? { runId, sessionId: 's-tell', projectName: 'Demo', title: 'Tell test', state: 'running', startedAt: Date.now(), turns: 1, filesChanged: 0 }
      : null),
  };
});

let dir: string;
const saved = process.env.CODOPTIC_STATE_DIR;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tell-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  pushed.alerts.length = 0;
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const ctx = (runId = 'run-tell', extra: Partial<CodeAgentContext> = {}) => ({ root: dir, runId, sessionId: 's-tell', projectId: 'p', ...extra }) as CodeAgentContext;
const tell = (input: Record<string, unknown>, c = ctx()) => tellPersonTool({ id: 't', name: 'tell_person', input }, c);

describe('tell_person', () => {
  it('sends a note once, through the phone channel, as a normal note', async () => {
    const first = await tell({ message: 'The migration needs your call: keep the old column?' });
    expect(first.isError).toBeFalsy();
    expect(first.content).toMatch(/Told the person \(normal\)/);
    expect(pushed.alerts).toHaveLength(1);
    expect(pushed.alerts[0]).toMatchObject({ event: 'finished', note: 'The migration needs your call: keep the old column?', urgent: false });
  });

  it('does not send the same text twice for a run, but a new text is sent', async () => {
    await tell({ message: 'Build finished with 2 warnings in src/app.ts.' });
    const again = await tell({ message: 'Build finished with 2 warnings in src/app.ts.' });
    expect(again.content).toMatch(/Not sent again/);
    expect(pushed.alerts).toHaveLength(1);
    await tell({ message: 'Build now passes with 0 warnings.' });
    expect(pushed.alerts).toHaveLength(2);
  });

  it('an urgent note goes as needs-you', async () => {
    await tell({ message: 'The deploy is blocked: the account has no credit left.', urgency: 'urgent' });
    expect(pushed.alerts[0]).toMatchObject({ event: 'needsYou', urgent: true });
  });

  it('removes a secret before it is sent', async () => {
    await tell({ message: 'The key sk-live1234567890abcdefghij1234 was rejected; check the settings.' });
    expect(pushed.alerts[0]!.note).not.toContain('sk-live1234567890abcdefghij1234');
  });

  it('refuses an empty note, a helper, and a run that is not on record', async () => {
    expect((await tell({ message: '  ' })).isError).toBe(true);
    expect((await tell({ message: 'hello there, a note' }, ctx('run-tell', { isSubagent: true }))).isError).toBe(true);
    const missing = await tell({ message: 'hello there, a note' }, ctx('run-gone'));
    expect(missing.isError).toBe(true);
    expect(pushed.alerts).toHaveLength(0);
  });
});

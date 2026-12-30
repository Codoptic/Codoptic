import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CodeAgentContext } from '../tools/context';
import { forgetRunCommands } from '../loopJournal/evidence';
import { loopJournalTool } from '../loopJournal/tool';
import { isWithdrawn, resetWithdrawals } from '../loopJournal/withdrawal';

// A helper's loop_journal call that is refused again and again is withdrawn after the second identical refusal.

const SESSION = 'loop-h1';
let dir: string;
const saved = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'loopjournal-withdraw-'));
  process.env.CODOPTIC_STATE_DIR = dir;
  forgetRunCommands(SESSION);
  resetWithdrawals();
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const helper = (extra: Partial<CodeAgentContext> = {}) => ({ root: dir, runId: 'run-h', sessionId: 'parent-session', projectId: 'p', isSubagent: true, journalId: SESSION, ...extra }) as CodeAgentContext;
const record = (input: Record<string, unknown>, extra?: Partial<CodeAgentContext>) => loopJournalTool({ id: '1', name: 'loop_journal', input: { do: 'record', ...input } }, helper(extra));

describe('a refused journal call', () => {
  it('names the one call that is right now', async () => {
    const out = await record({ stage: 'Test', summary: 'npm test ran 12 tests' });
    expect(out.isError).toBe(true);
    expect(out.content).toContain('out of order: Investigate is next');
    expect(out.content).toContain('loop_journal with do "record" and stage "Investigate"');
  });

  it('takes the tool away from the helper after the second identical refusal, and says so', async () => {
    await record({ stage: 'Test', summary: 'npm test ran 12 tests' });
    const second = await record({ stage: 'Test', summary: 'npm test ran 12 tests' });
    expect(second.content).toContain('taken away from this helper');
    expect(isWithdrawn(SESSION)).toBe(true);
    const third = await record({ stage: 'Investigate', summary: 'read src/app.ts, 3 files' });
    expect(third.isError).toBe(true);
    expect(third.content).toContain('taken away from this helper');
  });

  it('does not withdraw when the refusals differ', async () => {
    await record({ stage: 'Test', summary: 'npm test ran 12 tests' });
    await record({ stage: 'Verify', summary: 'npm test ran 12 tests' });
    expect(isWithdrawn(SESSION)).toBe(false);
  });

  it('refuses a helper with no journal of its own, instead of writing to the parent session journal', async () => {
    const out = await loopJournalTool({ id: '1', name: 'loop_journal', input: { do: 'next' } }, helper({ journalId: undefined }));
    expect(out.isError).toBe(true);
    expect(out.content).toContain('no journal of its own');
  });
});

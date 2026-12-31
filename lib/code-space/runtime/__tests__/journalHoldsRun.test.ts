import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from '../agentRuntime';
import { changeJournal, loadJournal } from '../loopJournal/store';
import { emptyJournal, type Journal } from '../loopJournal/journal';

// While the loop journal's own decision says the loop goes on, the run cannot finish: an attempt is answered with what is open.

// The model's replies here are a fixed list, with none for the question whether the person asked for a change. They did.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => true, answered: async () => false }) }));

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return { chatTurnWithTools, chatTurnWithToolsStream: async function* (...args: unknown[]) { yield { type: 'final', turn: await chatTurnWithTools(...args) }; } };
});
const mocked = vi.mocked(chatTurnWithTools);

let dir: string;
let root: string;
const NAMES = ['CODE_SPACE_SESSION_THREAD_DIR', 'CODOPTIC_STATE_DIR', 'OPENAI_API_KEY'] as const;
const saved = NAMES.map((name) => process.env[name]);

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-journal-holds-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.OPENAI_API_KEY = 'sk-test-not-real';
});
afterEach(async () => {
  NAMES.forEach((name, i) => { if (saved[i] === undefined) delete process.env[name]; else process.env[name] = saved[i]; });
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

const done = (summary: string): AssistantTurn => ({ text: '', stopReason: 'tool_use', toolCalls: [{ id: `done-${Math.random()}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });
const SESSION = 's-journal-holds';

/** Round 1 ran Revalidate and its own decision says to continue: the round is not passing. */
async function openRoundOnJournal(decision: Journal['rounds'][number]['decision']): Promise<void> {
  await changeJournal(SESSION, (journal) => {
    const next = emptyJournal(SESSION, Date.now());
    next.rounds = [{
      n: 1, startedAt: Date.now() - 1_000,
      entries: [{ stage: 'Revalidate', at: Date.now(), runId: 'old', summary: '1 test still fails', acceptance: 'fail', open: 1, evidence: [] }],
      decision, decisionNote: 'Round 1 is not passing yet. Start the next round at Investigate.',
    }];
    journal.rounds = next.rounds;
    journal.updatedAt = Date.now();
  });
}

describe('a run with an open journal round', () => {
  it('does not finish on a text reply or an attempt until the journal decides complete', async () => {
    const seen: Array<{ role: string; content: unknown }[]> = [];
    let calls = 0;
    mocked.mockImplementation(async (...args: unknown[]) => {
      calls += 1;
      seen.push(JSON.parse(JSON.stringify(args[1])));
      // The round is decided during the run, after the person's message.
      if (calls === 1) await openRoundOnJournal('continue');
      if (calls === 1) return { text: 'I think it is done.', stopReason: 'end_turn', toolCalls: [] };
      if (calls === 3) {
        await changeJournal(SESSION, (journal) => {
          const round = journal.rounds.at(-1)!;
          round.decision = 'complete';
          round.decisionNote = 'Round 1 passed: every check ran and exited 0.';
        });
      }
      return done('It is done.');
    });
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run({
      sessionId: SESSION, projectRoot: root, projectName: 'p', messages: [{ role: 'user', content: 'Keep working until the checks pass' }], mode: 'code', model: 'test', providerId: 'openai',
      openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [],
    } as never, (event) => void events.push(event));
    const ended = events.flatMap((event) => (event.type === 'structured_event' && event.event.type === 'run.completed' ? [event.event.payload as { status: string }] : []));
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(seen[1])).toContain('not passing yet');
    expect(JSON.stringify(seen[2])).toContain('Cannot complete yet');
    const sentBack = events.flatMap((event) => (event.type === 'structured_event' && event.event.type === 'completion.sent_back' ? [event.event.payload as { reason: string; noToolCall?: boolean }] : []));
    expect(sentBack[0]).toMatchObject({ noToolCall: true, reason: expect.stringContaining('not passing yet') });
    expect(sentBack[1]!.reason).toContain('Cannot complete yet');
    expect(ended).toMatchObject([{ status: 'verified' }]);
    expect((await loadJournal(SESSION)).rounds.at(-1)!.decision).toBe('complete');
  }, 30_000);

  it('does not finish while round 1 is open and still has no decision', async () => {
    await changeJournal(SESSION, (journal) => {
      journal.rounds = [{ n: 1, startedAt: Date.now(), entries: [] }];
      journal.updatedAt = Date.now();
    });
    const seen: string[] = [];
    let calls = 0;
    mocked.mockImplementation(async (...args: unknown[]) => {
      calls += 1;
      seen.push(JSON.stringify(args[1]));
      if (calls === 2) {
        await changeJournal(SESSION, (journal) => {
          const round = journal.rounds.at(-1)!;
          round.decision = 'complete';
          round.decisionNote = 'Round 1 passed: every check ran and exited 0.';
        });
      }
      return done('It is done.');
    });
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run({
      sessionId: SESSION, projectRoot: root, projectName: 'p', messages: [{ role: 'user', content: 'Keep working until the checks pass' }], mode: 'code', model: 'test', providerId: 'openai',
      openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [],
    } as never, (event) => void events.push(event));
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(seen.join('\n')).toMatch(/still open: record Investigate next/);
    expect(events.some((event) => event.type === 'structured_event' && event.event.type === 'run.completed')).toBe(true);
  }, 30_000);

  it('lets a question asked after the round be answered: reminded once, then it may end', async () => {
    await openRoundOnJournal('continue');
    await new Promise((resolve) => setTimeout(resolve, 20));
    const seen: string[] = [];
    mocked.mockImplementation(async (...args: unknown[]) => {
      seen.push(JSON.stringify(args[1]));
      return done('The port is 3000.');
    });
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run({
      sessionId: SESSION, projectRoot: root, projectName: 'p', messages: [{ role: 'user', content: 'Which port does it use?' }], mode: 'code', model: 'test', providerId: 'openai',
      openTabs: [], toolBudget: 10, autonomy: 'full_access_local', attachments: [],
    } as never, (event) => void events.push(event));
    // Other parts of a run ask the model too, so the reminders in the longest conversation are counted, not the calls.
    const reminders = Math.max(...seen.map((text) => text.split('The person has written since').length - 1));
    expect(reminders).toBe(1);
    expect(events.some((event) => event.type === 'structured_event' && event.event.type === 'run.completed')).toBe(true);
    expect((await loadJournal(SESSION)).rounds.at(-1)!.decision).toBe('continue');
  }, 30_000);
});

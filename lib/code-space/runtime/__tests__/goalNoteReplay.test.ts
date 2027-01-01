import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { AgentRuntime } from '../agentRuntime';
import { loadGoal } from '../goalStore';
import { loadJournal } from '../loopJournal/store';
import { STAGES } from '../loopJournal/journal';
import { checkNote } from '../run/runNotes';

// W1 review 6: a replay with a scripted model. A goal whose change is near empty: the checks pass early, and Codoptic's note about
// them reaches the agent once, between two of its turns. The agent is asked for nothing extra and finishes.

const queued = vi.hoisted(() => ({ notes: [] as string[] }));
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => true, answered: async () => false }) }));
vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return { chatTurnWithTools, chatTurnWithToolsStream: async function* (...args: unknown[]) { yield { type: 'final', turn: await chatTurnWithTools(...args) }; } };
});
// The real queue, except that the replay puts the note into the run's next turn exactly as the driver does.
vi.mock('../run/runNotes', async (importOriginal) => {
  const real = await importOriginal<typeof import('../run/runNotes')>();
  return { ...real, takeAgentNotes: () => queued.notes.splice(0) };
});

const mocked = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const call = (name: string, input: Record<string, unknown>) => turn({ toolCalls: [{ id: `${name}-${Math.random()}`, name, input }] });
const done = (summary: string) => call('attempt_completion', { success: true, completedOriginalRequest: true, summary });
const declare = () => call('declare_work', { kind: 'other' });
const NEEDS_COMMAND = new Set(['Execute', 'Test', 'Revalidate']);

/** Walks the open journal round so the scripted run can finish (as goalMode does). */
async function journalCloseTurn(messages: ChatMessage[]): Promise<AssistantTurn | null> {
  const journal = await loadJournal('s-replay');
  const round = journal.rounds.at(-1);
  if (!round || round.decision === 'complete') return null;
  if (round.decision) return call('loop_journal', { do: 'record', stage: 'Investigate', summary: 'Investigate: README.md and a.txt after the last round' });
  const due = STAGES.find((stage) => !round.entries.some((entry) => entry.stage === stage));
  if (due) {
    const lastCall = messages.at(-2)?.toolCalls?.[0]?.name;
    if (NEEDS_COMMAND.has(due) && lastCall !== 'run_command') return call('run_command', { command: `echo ok-${due}`, description: 'Run a passing check' });
    return call('loop_journal', { do: 'record', stage: due, summary: `${due}: a.txt and one check recorded`, ...(due === 'Evaluate' || due === 'Audit' ? { findings: 0 } : {}), ...(due === 'Revalidate' ? { acceptance: 'pass', open: 0 } : {}) });
  }
  return call('loop_journal', { do: 'decide' });
}

let dir: string;
let root: string;
const saved = { threads: process.env.CODE_SPACE_SESSION_THREAD_DIR, state: process.env.CODOPTIC_STATE_DIR, key: process.env.OPENAI_API_KEY };

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-replay-'));
  root = path.join(dir, 'project');
  await mkdir(root);
  await writeFile(path.join(root, 'README.md'), '# p\n');
  process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(dir, 'threads');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  process.env.OPENAI_API_KEY = 'sk-test-not-real';
  mocked.mockReset();
  queued.notes.length = 0;
});

afterEach(async () => {
  for (const [name, value] of [['CODE_SPACE_SESSION_THREAD_DIR', saved.threads], ['CODOPTIC_STATE_DIR', saved.state], ['OPENAI_API_KEY', saved.key]] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});

describe('a goal with a near-empty change (scripted model)', () => {
  it('gives the agent the check note once, asks nothing more, and the run finishes when the judge says met', async () => {
    const note = checkNote({ failed: [], passed: ['npm run test'], unchecked: [], openRequirements: 0 })!;
    const agentCalls: ChatMessage[][] = [];
    mocked.mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as ChatMessage[];
      const offered = ((args[2] as Array<{ name: string }> | undefined) ?? []).map((tool) => tool.name);
      if (offered.includes('goal_verdict')) return call('goal_verdict', { unmet: [], reason: 'a.txt exists.' });
      if (offered.includes('goal_checklist')) return call('goal_checklist', { items: ['a.txt exists'] });
      if (offered.includes('things_to_look_up')) return call('none', {});
      // The goal's own helpers (checks on the demand, the page, the claims) answer with their own tools, not the agent's script.
      if (offered.includes('points_to_check')) return call('points_to_check', { points: [] });
      if (offered.includes('where_demands_are')) return call('where_demands_are', { in_comments: false, words: '' });
      if (offered.includes('documents_to_follow')) return call('documents_to_follow', { documents: [], words: '' });
      if (offered.includes('read_result')) return call('read_result', { correct: '', correct_kind: 'other', found: '', verdict: 'cannot_tell', wrong_part: '', missing_part: '', why: 'not checked', stands: false });
      if (offered.includes('weigh_claim')) return call('weigh_claim', { input_valid: false, evidence_exact: false, working: 'none', claim_holds: false, why: 'not checked' });
      if (offered.includes('asked_to_change')) return call('asked_to_change', { about: 'none', asked: false, words: '' });
      if (offered.includes('rule_applies')) return call('rule_applies', { arguments: [], conditions: [], applies: false });
      if (offered.includes('report')) return call('report', { steps: 'none', seen: 'nothing to try', verdict: 'not_tried' });
      if (offered.includes('record_verdict')) return call('record_verdict', { verdict: 'pass', concern: '' });
      if (!offered.length) return done('Checked.');
      const last = (messages.at(-1)?.toolResults ?? []).map((item) => item.content).join('\n');
      if (/declare the work first/.test(last)) return declare();
      const closing = /journal records a complete round|Round 1 is still open/.test(last) ? await journalCloseTurn(messages) : null;
      if (closing) return closing;
      agentCalls.push(JSON.parse(JSON.stringify(messages)));
      if (agentCalls.length === 1) {
        queued.notes.push(note); // what the driver queues when the check passes
        return turn({ toolCalls: [{ id: 'declare', name: 'declare_work', input: { kind: 'other' } }, { id: 'write', name: 'create_files', input: { files: [{ path: 'a.txt', content: 'a\n', reason: 'x' }] } }] });
      }
      return done('Wrote a.txt.');
    });
    const events: AgentSSEEvent[] = [];
    const request = { sessionId: 's-replay', projectRoot: root, projectName: 'p', messages: [{ role: 'user' as const, content: '/goal a.txt exists' }], mode: 'code' as const, model: 'test', providerId: 'openai' as const, apiKey: 'sk-test-secret-value', openTabs: [], toolBudget: 80, autonomy: 'full_access_local' as const, attachments: [] };
    await new AgentRuntime().run(request, (event) => void events.push(event));
    expect(await readFile(path.join(root, 'a.txt'), 'utf8')).toBe('a\n');
    // The note is absent before the agent's second turn, present in it exactly once, and tagged as a note, not the person's words.
    const copies = agentCalls.map((messages) => messages.filter((message) => message.content === note));
    expect(copies[0]).toHaveLength(0);
    expect(copies[1]).toHaveLength(1);
    expect(copies[1]![0]!.harness).toBe('note');
    expect(copies.every((found) => found.length <= 1)).toBe(true);
    expect((await loadGoal('s-replay'))!.status).toBe('met');
  }, 40_000);
});

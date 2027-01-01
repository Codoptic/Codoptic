import { readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ProviderSession } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { PermissionManager } from '../permissionManager';
import { SubagentRunner } from '../subagentRunner';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { helperHome } from '../helperRetain';
import { loadTeam, recordTeamDecision } from '../team/teamStore';
import { alreadyRead } from './alreadyRead';
import { forgetActiveCheckpoints } from '../helperCheckpoint';

// A restart of a run with a team, through the real runner. The first process is abandoned while three helpers hang, one of them
// with a message it has not read. A resuming run carries the helpers on and reads the message once; an ordinary run waits for the person.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const SESSION: ProviderSession = { id: 'openai', model: 'test', apiKey: '' };
const NEVER = (): Promise<AssistantTurn> => new Promise<AssistantTurn>(() => undefined);
const RUN = 'run-team-restart';
const SESSION_ID = 'sess-team-restart';
const MAIL = 'The interface is Y.';
type RuntimeEvent = { type: string; payload: unknown; createdAt?: number };

let tmpDir: string;
let stateDir: string;
let runners: SubagentRunner[] = [];
let restarted = false;
const previous = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'team-restart-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'team-restart-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  runners = [];
  restarted = false;
  mockedTurn.mockReset();
});
afterEach(async () => {
  for (const runner of runners) runner.dispose();
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(tmpDir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const marked = (messages: unknown, marker: string) => JSON.stringify(messages).includes(marker);
const finish = (summary: string): AssistantTurn => ({ text: '', stopReason: 'end_turn', toolCalls: [{ id: `done-${summary}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });
async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!check()) throw new Error('condition not reached');
}

function parentWith(events: RuntimeEvent[]): CodeAgentContext {
  return {
    root: tmpDir, runId: RUN, projectId: 'proj-1', sessionId: SESSION_ID, autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async (type, payload) => { events.push({ type, payload, createdAt: Date.now() }); },
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}

/**
 * Each helper takes one step (a read that fails), so it is saved as running, and then holds in its next model call. Helper h1 sends
 * h3 a message once h3 is holding; h3 has not read it when the process is cut off. After the restart every helper finishes.
 */
function scriptHolders(h3Entered: () => void, gateH1: Promise<void>): void {
  const calls = new Map<string, number>();
  mockedTurn.mockImplementation(async (_session, messages) => {
    if (restarted) return finish(`Finished after the restart: ${JSON.stringify(messages).includes(MAIL) ? 'read' : 'no mail'}`);
    const who = ['HOLD-ONE', 'HOLD-TWO', 'HOLD-THREE'].find((marker) => marked(messages, marker));
    if (!who) throw new Error('unexpected model call');
    const n = (calls.get(who) ?? 0) + 1;
    calls.set(who, n);
    if (n === 1) return { text: '', stopReason: 'tool_use', toolCalls: [{ id: `look-${who}`, name: 'read_file', input: { path: 'missing.txt' } }] };
    if (who === 'HOLD-THREE') h3Entered();
    if (who === 'HOLD-ONE' && !marked(messages, 'Sent to h3')) {
      await gateH1;
      return { text: '', stopReason: 'tool_use', toolCalls: [{ id: 'to-h3', name: 'team_message', input: { to: 'h3', text: MAIL } }] };
    }
    return NEVER();
  });
}

function startTeam(events: RuntimeEvent[]): { before: SubagentRunner; ready: Promise<void> } {
  let enteredH3: () => void = () => undefined;
  const h3Seen = new Promise<void>((resolve) => { enteredH3 = resolve; });
  let openH1: () => void = () => undefined;
  const gateH1 = new Promise<void>((resolve) => { openH1 = resolve; });
  scriptHolders(() => enteredH3(), gateH1);
  recordTeamDecision(tmpDir, helperHome(RUN, SESSION_ID), { team: true, reason: 'Three separate files.', title: 'Three files' });
  const before = new SubagentRunner(parentWith(events), SESSION, 'demo');
  runners.push(before);
  void before.spawn({ role: 'explorer', task: 'HOLD-ONE look', background: true });
  void before.spawn({ role: 'explorer', task: 'HOLD-TWO look', background: true });
  void before.spawn({ role: 'explorer', task: 'HOLD-THREE look', background: true });
  void h3Seen.then(() => openH1());
  return { before, ready: h3Seen.then(() => until(() => mailIsQueued())) };
}

/** Helper files kept on disk for this run's conversation (one per helper that has taken a step). */
const keptHelperFiles = (): number => {
  try {
    return readdirSync(stateDir, { recursive: true }).filter((name) => String(name).endsWith('.json') && String(name).includes('_helper-retain')).length;
  } catch {
    return 0;
  }
};

const mailIsQueued = () => loadTeam(tmpDir, helperHome(RUN, SESSION_ID)).mail.some((mail) => mail.to === 'h3' && mail.state === 'queued');

describe('a team across a restart', () => {
  it('a resuming run carries its team on: three members, and the unread message is read once', async () => {
    const events: RuntimeEvent[] = [];
    const { ready } = startTeam(events);
    await ready;
    expect(loadTeam(tmpDir, helperHome(RUN, SESSION_ID)).team?.members.map((member) => member.helperId)).toEqual(['h1', 'h2', 'h3']);

    // The process is cut off here: the first runner is abandoned, not disposed, and its saves have landed. A restart is a new process,
    // so the checkpoints the old process left active are forgotten.
    await until(() => keptHelperFiles() >= 3);
    restarted = true;
    forgetActiveCheckpoints();
    const after = new SubagentRunner(parentWith(events), SESSION, 'demo', { loadEvents: async () => events, resuming: true });
    runners.push(after);
    await after.ready();
    // Carried on after the restart: every helper has finished its resumed turns (before that, the replayed events show them cut off).
    await until(() => after.views().length === 3 && after.views().every((view) => view.state === 'done'));

    const team = loadTeam(tmpDir, helperHome(RUN, SESSION_ID));
    expect(team.team).toMatchObject({ mode: 'team', title: 'Three files' });
    expect(team.team?.members.map((member) => member.helperId)).toEqual(['h1', 'h2', 'h3']);
    const mail = team.mail.filter((item) => item.to === 'h3');
    expect(mail).toHaveLength(1);
    expect(mail[0]!.state).toBe('read');
    expect(typeof mail[0]!.readAt).toBe('number');
    // The message went into h3's prompt once, after the restart.
    const h3Prompts = mockedTurn.mock.calls.map((call) => JSON.stringify(call[1])).filter((text) => text.includes('HOLD-THREE'));
    expect(h3Prompts.at(-1)!.split(MAIL).length - 1).toBe(1);
  }, 30_000);

  it('an ordinary run does not carry helpers on by itself: the message waits until the person continues the helper', async () => {
    const events: RuntimeEvent[] = [];
    const { ready } = startTeam(events);
    await ready;
    restarted = true;
    const callsBefore = mockedTurn.mock.calls.length;
    const held = new SubagentRunner(parentWith(events), SESSION, 'demo', { loadEvents: async () => events, resuming: false });
    runners.push(held);
    await held.ready();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(mockedTurn.mock.calls.length).toBe(callsBefore);
    expect(held.views().every((view) => view.state !== 'running')).toBe(true);
    expect(loadTeam(tmpDir, helperHome(RUN, SESSION_ID)).mail.find((item) => item.to === 'h3')?.state).toBe('queued');

    // The person continues h3: it reads the message at its first step, once.
    await held.spawn({ role: 'explorer', task: 'HOLD-THREE look, carry on.', continueFrom: 'h3' } as never);
    await until(() => loadTeam(tmpDir, helperHome(RUN, SESSION_ID)).mail.find((item) => item.to === 'h3')?.state === 'read');
    const continued = mockedTurn.mock.calls.slice(callsBefore).map((call) => JSON.stringify(call[1])).filter((text) => text.includes(MAIL));
    expect(continued.length).toBeGreaterThan(0);
    expect(continued.at(-1)!.split(MAIL).length - 1).toBe(1);
  }, 30_000);
});

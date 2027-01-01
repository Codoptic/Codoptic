import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { PermissionManager } from '../permissionManager';
import { SubagentRunner } from '../subagentRunner';
import { TerminalRunner } from '../terminalRunner';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { loadTeam, saveTeam, teamFileOf } from '../team/teamStore';
import { alreadyRead } from './alreadyRead';
import { mkdirSync, readFileSync } from 'node:fs';

// team_message through the REAL runner: helpers A and B of one run, each answered by a scripted model. The mail is read from
// the conversation's team file, so what is checked is what is on disk and what the model was sent.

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
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const RUN = 'run-team-message';
const SESSION = 'sess-team-message';
let tmpDir: string;
let stateDir: string;
let runner: SubagentRunner | undefined;
let release: Array<() => void> = [];

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(os.tmpdir(), 'team-msg-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'team-msg-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  mockedTurn.mockReset();
  release = [];
});
afterEach(async () => {
  for (const open of release) open();
  runner?.dispose();
  runner = undefined;
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(tmpDir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 1000 && !check(); i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
  if (!check()) throw new Error('condition not reached');
}

function makeParent(): CodeAgentContext {
  return {
    root: tmpDir, runId: RUN, projectId: 'proj-1', sessionId: SESSION, autonomy: 'auto_safe_tools',
    emit: () => {}, emitRuntime: async () => undefined,
    ledger: new Map<string, LedgerEntry>(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(),
    readFiles: alreadyRead(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  };
}

const finish = (summary: string) => turn({ toolCalls: [{ id: `done-${summary.slice(0, 12)}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });
const send = (id: string, to: string, text: string) => turn({ toolCalls: [{ id, name: 'team_message', input: { to, text } }] });

/** The helper whose prompt is being sent: its task names it "helper A" or "helper B". */
const whoIs = (args: unknown[]): 'A' | 'B' | '?' => {
  const text = JSON.stringify(args[1]);
  if (text.includes('You are helper A.')) return 'A';
  if (text.includes('You are helper B.')) return 'B';
  return '?';
};
/** Every prompt text a helper was sent, in order. */
const promptsOf = (who: 'A' | 'B' | '?') => mockedTurn.mock.calls.filter((call) => whoIs(call as unknown[]) === who).map((call) => JSON.stringify(call[1]));
/** The last prompt sent to a helper: the tool results it was given are in it. */
const lastPromptOf = (who: 'A' | 'B' | '?'): string => promptsOf(who).at(-1) ?? '';

function startPair(): { ctx: CodeAgentContext; spawn: (task: string) => Promise<unknown> } {
  const ctx = makeParent();
  ctx.userRequest = 'Two helpers.';
  runner = new SubagentRunner(ctx, { id: 'openai', model: 'test', apiKey: '' }, 'demo');
  ctx.spawnSubagent = (request) => runner!.spawn(request);
  return { ctx, spawn: (task) => runner!.spawn({ role: 'explorer', task, background: true }) };
}

const stateOf = (ctx: CodeAgentContext, id: string) => ctx.helpers!.views().find((view) => view.id === id)?.state;

describe('team_message through the real runner', () => {
  it('reads a message once at the recipient\'s next step, framed as from another helper', async () => {
    let openB: () => void = () => undefined;
    const gateB = new Promise<void>((resolve) => { openB = resolve; });
    release.push(() => openB());
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const who = whoIs(args);
      const calls = promptsOf(who).length;
      if (who === 'A' && calls === 1) return send('a1', 'h2', 'The signature is X.');
      if (who === 'A') return finish('A sent the signature.');
      if (who === 'B' && calls === 1) { await gateB; return turn({ toolCalls: [{ id: 'b-read', name: 'read_file', input: { path: 'missing.txt' } }] }); }
      return finish('B used the signature.');
    });
    const { ctx, spawn } = startPair();
    await spawn('You are helper A. Tell helper B the signature.');
    await spawn('You are helper B. Wait for helper A.');
    await until(() => stateOf(ctx, 'h1') === 'done');
    openB();
    await until(() => stateOf(ctx, 'h2') === 'done');
    const finalB = promptsOf('B').at(-1) ?? '';
    expect(finalB).toContain('From helper h1 (explorer): The signature is X.');
    expect(finalB).toContain('not from the person');
    expect(finalB.split('The signature is X.').length - 1).toBe(1);
    expect(loadTeam(tmpDir, `session:${SESSION}`).mail.map((mail) => mail.state)).toEqual(['read']);
    expect(readFileSync(teamFileOf(tmpDir, `session:${SESSION}`), 'utf8')).toContain('"readAt"');
  }, 30_000);

  it('refuses an unknown name and names the helpers that exist', async () => {
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const who = whoIs(args);
      const calls = promptsOf(who).length;
      if (who === 'A' && calls === 1) return send('a-bad', 'h9', 'Hello?');
      if (who === 'A') return finish('A looked.');
      return finish('B was here.');
    });
    const { ctx, spawn } = startPair();
    await spawn('You are helper A. Try to reach a helper.');
    await spawn('You are helper B. Stand by.');
    await until(() => stateOf(ctx, 'h1') === 'done');
    expect(lastPromptOf('A')).toContain('No other helper named h9 in this run. The names are: h2 (explorer).');
    expect(loadTeam(tmpDir, `session:${SESSION}`).mail).toEqual([]);
  }, 30_000);

  it('refuses a message over 4,000 characters and keeps nothing', async () => {
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const who = whoIs(args);
      const calls = promptsOf(who).length;
      if (who === 'A' && calls === 1) return send('a-long', 'h2', 'x'.repeat(4001));
      if (who === 'A') return finish('A wrote too much.');
      return finish('B was here.');
    });
    const { ctx, spawn } = startPair();
    await spawn('You are helper A. Send a long note.');
    await spawn('You are helper B. Stand by.');
    await until(() => stateOf(ctx, 'h1') === 'done');
    expect(lastPromptOf('A')).toContain('the limit is 4,000. Write the full text to a file');
    expect(loadTeam(tmpDir, `session:${SESSION}`).mail).toEqual([]);
  }, 30_000);

  it('keeps a 600-character message in full for a helper that ended, and tells the lead once', async () => {
    const long = `Interface: ${'y'.repeat(589)}`;
    expect(long.length).toBe(600);
    let openA: () => void = () => undefined;
    const gateA = new Promise<void>((resolve) => { openA = resolve; });
    release.push(() => openA());
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const who = whoIs(args);
      const calls = promptsOf(who).length;
      if (who === 'B') return finish('B ended first.');
      if (calls === 1) { await gateA; return send('a-late', 'h2', long); }
      return finish('A sent it late.');
    });
    const { ctx, spawn } = startPair();
    await spawn('You are helper A. Wait, then send a note to helper B.');
    await spawn('You are helper B. Finish at once.');
    await until(() => stateOf(ctx, 'h2') === 'done');
    openA();
    await until(() => stateOf(ctx, 'h1') === 'done');
    const saved = loadTeam(tmpDir, `session:${SESSION}`).mail;
    expect(saved).toHaveLength(1);
    expect(saved[0]!.state).toBe('undelivered');
    expect(saved[0]!.text).toBe(long);
    const lead = ctx.helpers!.takeNotes();
    expect(lead.match(/was not read, because h2 had ended/g)).toHaveLength(1);
    expect(ctx.helpers!.takeNotes()).not.toContain('was not read, because h2 had ended');
  }, 30_000);

  it('refuses the third identical message to the same helper', async () => {
    let openB: () => void = () => undefined;
    const gateB = new Promise<void>((resolve) => { openB = resolve; });
    release.push(() => openB());
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const who = whoIs(args);
      const calls = promptsOf(who).length;
      if (who === 'B') { await gateB; return finish('B done.'); }
      if (calls <= 3) return send(`a-rep-${calls}`, 'h2', 'Ping, same text.');
      return finish('A repeated itself.');
    });
    const { ctx, spawn } = startPair();
    await spawn('You are helper A. Repeat yourself.');
    await spawn('You are helper B. Hold.');
    await until(() => stateOf(ctx, 'h1') === 'done');
    expect(lastPromptOf('A')).toContain('Sent to h2.');
    expect(lastPromptOf('A')).toContain('Sent to h2.');
    expect(lastPromptOf('A')).toContain('already sent h2 this same text twice');
    expect(loadTeam(tmpDir, `session:${SESSION}`).mail).toHaveLength(2);
    openB();
  }, 30_000);

  it('gives the lead one note when helpers only pass messages for twenty turns with no file change', async () => {
    let openB: () => void = () => undefined;
    const gateB = new Promise<void>((resolve) => { openB = resolve; });
    release.push(() => openB());
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const who = whoIs(args);
      const calls = promptsOf(who).length;
      if (who === 'B') { await gateB; return finish('B done.'); }
      if (calls <= 22) return send(`a-pp-${calls}`, 'h2', `Message number ${calls}.`);
      return finish('A stopped.');
    });
    const { ctx, spawn } = startPair();
    await spawn('You are helper A. Keep passing notes.');
    await spawn('You are helper B. Hold.');
    await until(() => stateOf(ctx, 'h1') === 'done');
    const lead = ctx.helpers!.takeNotes();
    expect(lead.match(/Helpers have sent 20 messages between them/g)).toHaveLength(1);
    openB();
  }, 30_000);

  it('never hands a held message to a new helper that would have the old one\'s name', async () => {
    // An earlier run in this conversation: h1 ended with a message nobody read, and was not kept.
    saveTeam(tmpDir, `session:${SESSION}`, { mail: [{ id: 'm1', from: 'h2', to: 'h1', text: 'Delete the old table.', state: 'undelivered', sentAt: 1 }] });
    mockedTurn.mockImplementation(async () => finish('A new helper worked.'));
    const { ctx, spawn } = startPair();
    await spawn('You are helper A. Do something else.');
    await until(() => ctx.helpers!.views().some((view) => view.state === 'done'));
    expect(ctx.helpers!.views().map((view) => view.id)).toEqual(['h3']);
    expect(promptsOf('A').join()).not.toContain('Delete the old table.');
    expect(loadTeam(tmpDir, `session:${SESSION}`).mail[0]!.state).toBe('undelivered');
  }, 30_000);

  it('goes on with the messages in memory when the team file cannot be written', async () => {
    let openB: () => void = () => undefined;
    const gateB = new Promise<void>((resolve) => { openB = resolve; });
    release.push(() => openB());
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const who = whoIs(args);
      const calls = promptsOf(who).length;
      if (who === 'A' && calls === 1) return send('a1', 'h2', 'The signature is X.');
      if (who === 'A') return finish('A sent the signature.');
      if (who === 'B' && calls === 1) { await gateB; return turn({ toolCalls: [{ id: 'b-read', name: 'read_file', input: { path: 'missing.txt' } }] }); }
      return finish('B used the signature.');
    });
    // A folder stands where the file has to go, as good as a full disk: every write fails.
    mkdirSync(teamFileOf(tmpDir, `session:${SESSION}`), { recursive: true });
    const { ctx, spawn } = startPair();
    await spawn('You are helper A. Tell helper B the signature.');
    await spawn('You are helper B. Wait for helper A.');
    await until(() => stateOf(ctx, 'h1') !== 'running');
    openB();
    await until(() => stateOf(ctx, 'h2') !== 'running');
    expect([stateOf(ctx, 'h1'), stateOf(ctx, 'h2')]).toEqual(['done', 'done']);
    expect((promptsOf('B').at(-1) ?? '').split('The signature is X.').length - 1).toBe(1);
  }, 30_000);
});

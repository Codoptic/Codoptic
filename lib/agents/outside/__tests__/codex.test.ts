import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codexAccess, codexAllowance, codexCause, createCodexAgent } from '../codex';
import type { OutsideAgent, OutsideSession, OutsideSignal } from '../types';

/**
 * A fake `codex app-server`: JSON-RPC lines on stdio, the methods and shapes of the installed 0.166.0 schema. The first user
 * text word picks a scenario. Every request it receives is logged, so the tests can check what Codoptic asked for.
 */
const FAKE_CODEX = `
import { appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
const log = process.argv[2];
const mode = process.argv[3] ?? 'ok';
if (process.argv.includes('--version')) { process.stdout.write('codex-cli 0.166.0\\n'); process.exit(0); }
const write = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const record = (value) => appendFileSync(log, JSON.stringify(value) + '\\n');
record({ pid: process.pid, env: { OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? null } });
let threadCount = 0;
let turnCount = 0;
let thread = null;
let current = null;
const serverReplies = new Map();
const note = (method, params) => write({ method, params });
function finish(turnId, status, error) {
  note('turn/completed', { threadId: thread, turn: { id: turnId, status, items: [], error: error ?? null } });
  current = null;
}
function agentText(turnId, id, text) {
  note('item/started', { threadId: thread, turnId, startedAtMs: 1, item: { type: 'agentMessage', id, text: '' } });
  note('item/completed', { threadId: thread, turnId, completedAtMs: 2, item: { type: 'agentMessage', id, text } });
}
const total = (n) => ({ totalTokens: n, inputTokens: n, cachedInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0, cacheWriteInputTokens: 0 });
function usage(turnId, tokens) {
  const last = { totalTokens: tokens, inputTokens: 10, cachedInputTokens: 2, outputTokens: 5, reasoningOutputTokens: 0, cacheWriteInputTokens: 0 };
  note('thread/tokenUsage/updated', { threadId: thread, turnId, tokenUsage: { total: total(tokens), last } });
}
async function scenario(turnId, text) {
  const word = text.split(' ')[0];
  if (word === 'hello') {
    note('item/agentMessage/delta', { threadId: thread, turnId, itemId: 'm1', delta: 'Hel' });
    note('item/agentMessage/delta', { threadId: thread, turnId, itemId: 'm1', delta: 'lo' });
    note('item/completed', { threadId: thread, turnId, completedAtMs: 2, item: { type: 'agentMessage', id: 'm1', text: 'Hello' } });
    usage(turnId, 15);
    usage(turnId, 15);
    finish(turnId, 'completed');
  } else if (word === 'plan') {
    note('turn/plan/updated', { threadId: thread, turnId, explanation: null, plan: [{ step: 'Read it', status: 'completed' }, { step: 'Fix it', status: 'inProgress' }] });
    note('turn/plan/updated', { threadId: thread, turnId, explanation: null, plan: [{ step: 'Read it', status: 'lost' }] });
    note('turn/plan/updated', { threadId: thread, turnId, plan: [null] });
    finish(turnId, 'completed');
  } else if (word === 'two') {
    note('item/agentMessage/delta', { threadId: thread, turnId, itemId: 'm1', delta: 'I will look.' });
    note('item/agentMessage/delta', { threadId: thread, turnId, itemId: 'm2', delta: 'All ' });
    note('item/agentMessage/delta', { threadId: thread, turnId, itemId: 'm2', delta: 'done.' });
    finish(turnId, 'completed');
  } else if (word === 'tools') {
    note('item/started', { threadId: thread, turnId, startedAtMs: 1, item: { type: 'commandExecution', id: 'c1', command: 'ls', cwd: '/x', commandActions: [], status: 'inProgress' } });
    note('item/completed', { threadId: thread, turnId, completedAtMs: 2, item: { type: 'commandExecution', id: 'c1', command: 'ls', cwd: '/x', commandActions: [], status: 'completed', aggregatedOutput: 'a.txt\\n', exitCode: 0 } });
    usage(turnId, 30);
    finish(turnId, 'completed');
  } else if (word === 'ask-allow' || word === 'ask-refuse') {
    write({ id: 900, method: 'item/commandExecution/requestApproval', params: { threadId: thread, turnId, itemId: 'c2', startedAtMs: 1, command: 'rm old.txt', reason: 'cleanup' } });
    const reply = await new Promise((resolve) => serverReplies.set(900, resolve));
    agentText(turnId, 'm2', 'decision:' + reply.decision);
    finish(turnId, 'completed');
  } else if (word === 'long') {
    note('item/agentMessage/delta', { threadId: thread, turnId, itemId: 'm3', delta: 'working' });
    current = {
      turnId,
      steer(input) { agentText(turnId, 'm4', 'steered:' + input[0].text); finish(turnId, 'completed'); },
      interrupt() { finish(turnId, 'interrupted'); },
    };
  } else if (word === 'slow') {
    note('item/agentMessage/delta', { threadId: thread, turnId, itemId: 'm5', delta: 'part' });
    const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    record({ grandchild: grandchild.pid });
    current = { turnId, interrupt() { finish(turnId, 'interrupted'); } };
  } else if (word === 'die') {
    note('item/agentMessage/delta', { threadId: thread, turnId, itemId: 'm6', delta: 'partial' });
    setTimeout(() => process.exit(4), 50);
  } else if (word === 'limit') {
    finish(turnId, 'failed', { message: 'You hit the usage limit', codexErrorInfo: 'usageLimitExceeded' });
  } else if (word === 'noise') {
    process.stdout.write('not json at all\\n');
    write({ method: 'thread/future/thing', params: { anything: 1 } });
    note('item/started', { threadId: 'some-other-thread', turnId, startedAtMs: 1, item: { type: 'weird' } });
    note('thread/tokenUsage/updated', { threadId: thread, turnId, tokenUsage: 'bad shape' });
    agentText(turnId, 'm7', 'fine');
    finish(turnId, 'completed');
  } else {
    agentText(turnId, 'm8', 'echo:' + text);
    finish(turnId, 'completed');
  }
}
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.id !== undefined && msg.method === undefined) {
    const resolve = serverReplies.get(msg.id);
    if (resolve) { serverReplies.delete(msg.id); resolve(msg.result); }
    return;
  }
  if (msg.method === undefined) return;
  record({ method: msg.method, params: msg.params ?? null });
  const p = msg.params ?? {};
  switch (msg.method) {
    case 'initialize':
      return write({ id: msg.id, result: { userAgent: 'fake', codexHome: '/tmp', platformFamily: 'unix', platformOs: 'macos' } });
    case 'initialized':
      return;
    case 'account/read':
      return write({ id: msg.id, result: mode === 'signedout' ? { account: null, requiresOpenaiAuth: true } : { account: { type: 'chatgpt', email: 'person@example.com', planType: 'plus' }, requiresOpenaiAuth: true } });
    case 'thread/start':
    case 'thread/resume': {
      thread = msg.method === 'thread/start' ? 'thr-' + (++threadCount) : p.threadId;
      if (msg.method === 'thread/resume') setTimeout(() => usage('turn-old', 7), 0);
      return write({ id: msg.id, result: { thread: { id: thread, cliVersion: '0.166.0' }, model: 'gpt-5', modelProvider: 'openai', cwd: p.cwd, approvalPolicy: p.approvalPolicy, approvalsReviewer: 'user', sandbox: { type: 'workspaceWrite' }, reasoningEffort: 'medium' } });
    }
    case 'turn/start': {
      const turnId = 'turn-' + (++turnCount);
      write({ id: msg.id, result: { turn: { id: turnId, items: [], status: 'inProgress' } } });
      note('turn/started', { threadId: thread, turn: { id: turnId, items: [], status: 'inProgress' } });
      scenario(turnId, p.input[0].text);
      return;
    }
    case 'turn/steer':
      write({ id: msg.id, result: { turnId: p.expectedTurnId } });
      if (current) current.steer(p.input);
      return;
    case 'turn/interrupt':
      write({ id: msg.id, result: {} });
      if (current) current.interrupt();
      return;
    case 'account/rateLimits/read':
      return write({ id: msg.id, result: { rateLimits: { limitId: 'codex', primary: { usedPercent: 42, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 10, windowDurationMins: 10080, resetsAt: 1900600000 }, credits: { hasCredits: true, unlimited: false, balance: '12.40' }, planType: 'plus', rateLimitReachedType: null }, rateLimitsByLimitId: null, ordinaryUsageAllowed: true, accountId: null } });
    case 'model/list':
      return write({ id: msg.id, result: { data: [{ id: 'gpt-5', displayName: 'GPT-5', hidden: false, isDefault: true }], nextCursor: null } });
    default:
      if (msg.id !== undefined) write({ id: msg.id, error: { code: -32601, message: 'unknown method' } });
  }
});
`;

let dir: string;
let sessions: OutsideSession[] = [];
let signals: OutsideSignal[];

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'codex-agent-'));
  sessions = [];
  signals = [];
});
afterEach(async () => {
  for (const session of sessions) await session.close();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const logPath = () => path.join(dir, 'log.jsonl');
const readLog = async () => {
  const text = await readFile(logPath(), 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, any>);
};
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function fake(mode = 'ok'): Promise<OutsideAgent> {
  const file = path.join(dir, 'fake-codex.mjs');
  await writeFile(file, FAKE_CODEX);
  return createCodexAgent({ command: process.execPath, prefix: [file, logPath(), mode] });
}

async function open(agent: OutsideAgent, extra: Partial<Parameters<OutsideAgent['open']>[0]> = {}): Promise<OutsideSession> {
  const session = await agent.open({ cwd: dir, access: 'full', onSignal: (signal) => signals.push(signal), ...extra });
  sessions.push(session);
  return session;
}

const usages = () => signals.filter((signal): signal is Extract<OutsideSignal, { type: 'usage' }> => signal.type === 'usage');
const texts = () => signals.flatMap((signal) => (signal.type === 'text' ? [signal.text] : []));

describe("Codex as another agent's program", () => {
  it('runs a turn with text, a command and usage, counting each reply once', async () => {
    const session = await open(await fake());
    expect(signals).toContainEqual({ type: 'session', id: 'thr-1' });

    expect(await session.send('hello')).toEqual({ end: 'done', text: 'Hello' });
    expect(texts().join('')).toBe('Hel' + 'lo');
    expect(usages()).toEqual([{ type: 'usage', usage: { model: 'gpt-5', inputTokens: 10, outputTokens: 5, cachedTokens: 2 } }]);

    signals.length = 0;
    expect(await session.send('tools')).toEqual({ end: 'done', text: '' });
    expect(signals).toContainEqual({ type: 'tool_start', id: 'c1', tool: 'run_command', input: { command: 'ls', cwd: '/x' } });
    expect(signals).toContainEqual({ type: 'tool_end', id: 'c1', output: 'a.txt\nExit code 0', failed: false });
    expect(usages()).toHaveLength(1);
  });

  it('goes on with a named thread when resumed, and does not start a new one', async () => {
    await open(await fake(), { resume: 'thr-old' });
    expect(signals).toContainEqual({ type: 'session', id: 'thr-old' });
    const methods = (await readLog()).map((line) => line.method);
    expect(methods).toContain('thread/resume');
    expect(methods).not.toContain('thread/start');
  });

  it('does not count the last reply again when it goes on with a conversation', async () => {
    const session = await open(await fake(), { resume: 'thr-old' });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(usages()).toEqual([]);
    await session.send('hello');
    expect(usages()).toHaveLength(1);
  });

  it("ends a turn with its last message's words only", async () => {
    const session = await open(await fake());
    expect(await session.send('two messages')).toEqual({ end: 'done', text: 'All done.' });
  });

  it('gives its plan as a whole list, and nothing for one that does not read', async () => {
    const session = await open(await fake());
    await session.send('plan');
    expect(signals.filter((signal) => signal.type === 'todos')).toEqual([{ type: 'todos', items: [{ text: 'Read it', state: 'done' }, { text: 'Fix it', state: 'in_progress' }] }]);
  });

  it('steers a running turn, which then reads the new message', async () => {
    const session = await open(await fake());
    const turn = session.send('long one');
    await vi.waitFor(() => expect(texts()).toContain('working'));
    expect(await session.steer('also this')).toBe('now');
    expect(await turn).toEqual({ end: 'done', text: 'steered:also this' });
  });

  it('ends a turn on interrupt, and ends the whole process group on close', async () => {
    const session = await open(await fake());
    const turn = session.send('slow');
    await vi.waitFor(() => expect(texts()).toContain('part'));
    await session.interrupt();
    expect(await turn).toEqual({ end: 'stopped', text: 'part' });
    await session.close();
    const grandchild = (await readLog()).find((line) => line.grandchild)?.grandchild as number;
    expect(grandchild).toBeGreaterThan(0);
    await vi.waitFor(() => expect(alive(grandchild)).toBe(false), { timeout: 5_000 });
  });

  it('ends a turn on the abort signal', async () => {
    const controller = new AbortController();
    const session = await open(await fake(), { signal: controller.signal });
    const turn = session.send('slow');
    await vi.waitFor(() => expect(texts()).toContain('part'));
    controller.abort();
    expect(await turn).toEqual({ end: 'stopped', text: 'part' });
  });

  it('answers an approval the person accepts', async () => {
    const session = await open(await fake());
    const turn = session.send('ask-allow');
    await vi.waitFor(() => expect(signals.some((signal) => signal.type === 'ask')).toBe(true));
    expect(signals).toContainEqual({ type: 'ask', ask: { id: '900', kind: 'permission', title: 'Run a command?', detail: 'rm old.txt' } });
    await session.answer('900', { allow: true });
    expect(await turn).toEqual({ end: 'done', text: 'decision:accept' });
  });

  it('declines an approval the person refuses, and the turn goes on', async () => {
    const session = await open(await fake());
    const turn = session.send('ask-refuse');
    await vi.waitFor(() => expect(signals.some((signal) => signal.type === 'ask')).toBe(true));
    await session.answer('900', { allow: false });
    expect(await turn).toEqual({ end: 'done', text: 'decision:decline' });
  });

  it('resolves a turn when the program exits in the middle of it', async () => {
    const session = await open(await fake());
    expect(await session.send('die now')).toMatchObject({ end: 'failed', cause: 'other' });
  });

  it('reports a usage limit from its structured error, not from the words', async () => {
    const session = await open(await fake());
    expect(await session.send('limit now')).toMatchObject({ end: 'failed', cause: 'allowance_used', text: 'You hit the usage limit' });
  });

  it('reports signed out from the account it reads, without keeping the account', async () => {
    const status = await (await fake('signedout')).status();
    expect(status).toMatchObject({ installed: true, signedIn: false });
    const signedIn = await (await fake('ok')).status();
    expect(signedIn.signedIn).toBe(true);
    expect(JSON.stringify(signedIn)).not.toContain('person@example.com');
  });

  it('reads the limits without starting a thread', async () => {
    const agent = await fake();
    const allowance = await agent.allowance();
    expect(allowance).toMatchObject({
      plan: 'plus',
      credit: '12.40',
      windows: [
        { name: '5 hours', usedPercent: 42, resetsAt: 1900000000000 },
        { name: 'Week', usedPercent: 10, resetsAt: 1900600000000 },
      ],
    });
    expect((await readLog()).map((line) => line.method)).not.toContain('thread/start');
  });

  it('lists the models the program reports', async () => {
    expect(await (await fake()).models()).toEqual([{ id: 'gpt-5', name: 'GPT-5' }]);
  });

  it('ignores what it does not know and still finishes the turn', async () => {
    const session = await open(await fake());
    expect(await session.send('noise here')).toEqual({ end: 'done', text: 'fine' });
  });

  it('starts with no key in its environment', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-0123456789abcdef0123');
    await open(await fake());
    expect((await readLog())[0]?.env.OPENAI_API_KEY).toBeNull();
  });

  it('sets the sandbox and approval policy for each access level', () => {
    expect(codexAccess('full')).toEqual({ approvalPolicy: 'never', sandbox: 'danger-full-access' });
    expect(codexAccess('guarded')).toEqual({ approvalPolicy: 'on-request', sandbox: 'workspace-write' });
    expect(codexAccess('full', true)).toEqual({ approvalPolicy: 'on-request', sandbox: 'read-only' });
  });

  it('sends those settings with the thread it starts', async () => {
    await open(await fake(), { access: 'guarded' });
    const start = (await readLog()).find((line) => line.method === 'thread/start');
    expect(start?.params).toMatchObject({ approvalPolicy: 'on-request', sandbox: 'workspace-write', cwd: dir });
  });

  it('maps only the structured error code to a cause, and reads the allowance windows', () => {
    expect(codexCause('unauthorized')).toBe('signed_out');
    expect(codexCause('serverOverloaded')).toBe('outage');
    expect(codexCause(null)).toBe('other');
    expect(codexAllowance(null, 1)).toBeNull();
    expect(codexAllowance({ primary: { usedPercent: 250, windowDurationMins: 60 } }, 1)?.windows).toEqual([{ name: '60 min', usedPercent: 100 }]);
  });
});

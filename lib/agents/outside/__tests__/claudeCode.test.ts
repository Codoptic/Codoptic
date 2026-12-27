import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readClaudeUsage, claudeArgs, claudeAllowance, claudeCause, createClaudeCodeAgent, readClaudeSignIn } from '../claudeCode';
import type { OutsideAgent, OutsideSession, OutsideSignal, OutsideTurn } from '../types';

/**
 * A fake `claude` that speaks the stream-json protocol the installed binary uses. It writes each start's flags and the few
 * environment variables the tests care about to a log, so the tests can check what Codoptic really passed.
 * Each user message picks a scenario by its first word.
 */
const FAKE_CLAUDE = `
import { appendFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
const log = process.argv[2];
const flags = process.argv.slice(3);
const out = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
const record = (value) => appendFileSync(log, JSON.stringify(value) + '\\n');
if (flags[0] === '--version') { process.stdout.write('2.1.304 (Claude Code)\\n'); process.exit(0); }
if (flags.includes('/usage')) { out({ result: 'Usage is not available' }); process.exit(0); }
if (flags[0] === 'auth') {
  out({ loggedIn: process.env.FAKE_CLAUDE_SIGNED_OUT !== '1', authMethod: 'claude.ai', subscriptionType: 'max', email: 'person@example.com', orgName: 'Org' });
  process.exit(0);
}
const env = {};
for (const key of ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) env[key] = process.env[key] ?? null;
record({ pid: process.pid, flags, env });
const sessionId = flags.includes('--resume') ? flags[flags.indexOf('--resume') + 1] : 'sess-new';
out({ type: 'system', subtype: 'init', session_id: sessionId });
let interrupt = null;
const permissions = new Map();
let chain = Promise.resolve();
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const usage = (input, output, cache) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: cache ?? 0, cache_creation_input_tokens: 0 });
async function scenario(text) {
  const word = text.split(' ')[0];
  if (word === 'hello') {
    out({ type: 'stream_event', event: { type: 'message_start', message: { id: 'msg1' } } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hel' } } });
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'lo' } } });
    out({ type: 'assistant', message: { id: 'msg1', model: 'claude-fake', content: [{ type: 'text', text: 'Hello' }], usage: usage(10, 1, 5) } });
    out({ type: 'assistant', message: { id: 'msg1', model: 'claude-fake', content: [{ type: 'text', text: 'Hello' }], usage: usage(10, 3, 5) } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'Hello' });
  } else if (word === 'tools') {
    out({ type: 'assistant', message: { id: 'msg2', model: 'claude-fake', content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'ls' } }], usage: usage(20, 4) } });
    out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'a.txt', is_error: false }] } });
    out({ type: 'assistant', message: { id: 'msg3', model: 'claude-fake', content: [{ type: 'text', text: 'Listed' }], usage: usage(30, 2) } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'Listed' });
  } else if (word === 'ask-allow' || word === 'ask-refuse') {
    out({ type: 'control_request', request_id: 'perm-1', request: { subtype: 'can_use_tool', tool_name: 'Write', input: { path: 'x' }, tool_use_id: 'tu9', description: 'Write x' } });
    const answer = await new Promise((resolve) => permissions.set('perm-1', resolve));
    const reply = answer.response.response;
    const text = reply.behavior === 'allow' ? 'wrote' : 'refused: ' + reply.message;
    out({ type: 'assistant', message: { id: 'msg4', model: 'claude-fake', content: [{ type: 'text', text }], usage: usage(5, 1) } });
    out({ type: 'result', subtype: 'success', is_error: false, result: text });
  } else if (word === 'question') {
    const input = { questions: [{ question: 'Red or blue?', header: 'Colour', multiSelect: false, options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue' }] }] };
    out({ type: 'control_request', request_id: 'q-1', request: { subtype: 'can_use_tool', tool_name: 'AskUserQuestion', input, tool_use_id: 'tu10' } });
    await new Promise((resolve) => (interrupt = resolve));
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Interrupted'] });
  } else if (word === 'slow') {
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'part' } } });
    const grandchild = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    record({ grandchild: grandchild.pid });
    await new Promise((resolve) => (interrupt = resolve));
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Interrupted'] });
  } else if (word === 'long') {
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'one' } } });
    await wait(80);
    out({ type: 'result', subtype: 'success', is_error: false, result: 'one' });
  } else if (word === 'die') {
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } } });
    await wait(50);
    process.exit(3);
  } else if (word === 'auth') {
    out({ type: 'assistant', message: { id: 'msg5', model: 'claude-fake', error: 'authentication_failed', content: [{ type: 'text', text: 'Please log in' }], usage: usage(1, 1) } });
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Invalid credentials' });
  } else if (word === 'limit') {
    out({ type: 'assistant', message: { id: 'msg6', model: 'claude-fake', error: 'rate_limit', content: [], usage: usage(1, 1) } });
    out({ type: 'result', subtype: 'success', is_error: true, result: 'Limit reached' });
  } else if (word === 'rate') {
    out({ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.42, resetsAt: 1900000000, unifiedWindows: { five_hour: { utilization: 0.42, resetsAt: 1900000000 } } }, uuid: 'u1', session_id: sessionId });
    out({ type: 'assistant', message: { id: 'msg7', model: 'claude-fake', content: [{ type: 'text', text: 'ok' }], usage: usage(2, 1) } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok' });
  } else if (word === 'noise') {
    process.stdout.write('this is not json\\n');
    out({ type: 'mystery', payload: { anything: true } });
    out({ type: 'assistant', message: 'not an object' });
    out({ type: 'stream_event', event: 'odd' });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'still fine' });
  } else {
    out({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'echo:' + text } } });
    out({ type: 'result', subtype: 'success', is_error: false, result: 'echo:' + text });
  }
}
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'control_request') {
    if (msg.request.subtype === 'initialize') out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: { commands: [], models: [{ value: 'sonnet', displayName: 'Sonnet' }] } } });
    else if (msg.request.subtype === 'interrupt') {
      out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: {} } });
      if (interrupt) interrupt();
    } else out({ type: 'control_response', response: { subtype: 'error', request_id: msg.request_id, error: 'unsupported' } });
    return;
  }
  if (msg.type === 'control_response') {
    const resolve = permissions.get(msg.response.request_id);
    if (resolve) { permissions.delete(msg.response.request_id); resolve(msg); }
    return;
  }
  if (msg.type === 'user') {
    const text = typeof msg.message.content === 'string' ? msg.message.content : '';
    chain = chain.then(() => { out({ type: 'user', uuid: msg.uuid, isReplay: true, message: msg.message }); return scenario(text); });
  }
});
`;

let dir: string;
let sessions: OutsideSession[] = [];
let signals: OutsideSignal[];

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'claude-agent-'));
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

async function fake(): Promise<OutsideAgent> {
  const file = path.join(dir, 'fake-claude.mjs');
  await writeFile(file, FAKE_CLAUDE);
  return createClaudeCodeAgent({ command: process.execPath, prefix: [file, logPath()] });
}

async function open(agent: OutsideAgent, extra: Partial<Parameters<OutsideAgent['open']>[0]> = {}): Promise<OutsideSession> {
  const session = await agent.open({
    cwd: dir,
    access: 'full',
    onSignal: (signal) => signals.push(signal),
    ...extra,
  });
  sessions.push(session);
  return session;
}

const usages = () => signals.filter((signal): signal is Extract<OutsideSignal, { type: 'usage' }> => signal.type === 'usage');
const texts = () => signals.flatMap((signal) => (signal.type === 'text' ? [signal.text] : []));

describe("Claude Code as another agent's program", () => {
  it('runs a turn with text, tools and usage, counting each reply once', async () => {
    const agent = await fake();
    const session = await open(agent);
    expect(signals).toContainEqual({ type: 'session', id: 'sess-new' });

    const hello: OutsideTurn = await session.send('hello');
    expect(hello).toEqual({ end: 'done', text: 'Hello' });
    expect(texts().join('')).toBe('Hello');
    expect(usages()).toEqual([{ type: 'usage', usage: { model: 'claude-fake', inputTokens: 15, outputTokens: 3, cachedTokens: 5 } }]);

    signals.length = 0;
    const tools = await session.send('tools');
    expect(tools).toEqual({ end: 'done', text: 'Listed' });
    expect(signals).toContainEqual({ type: 'tool_start', id: 'tu1', tool: 'Bash', input: { command: 'ls' } });
    expect(signals).toContainEqual({ type: 'tool_end', id: 'tu1', output: 'a.txt', failed: false });
    expect(usages().map((signal) => signal.usage.outputTokens)).toEqual([4, 2]);
  });

  it('goes on with a named conversation when resumed', async () => {
    const agent = await fake();
    await open(agent, { resume: 'abc-123' });
    expect(signals).toContainEqual({ type: 'session', id: 'abc-123' });
    expect((await readLog())[0]?.flags).toContain('--resume');
    expect((await readLog())[0]?.flags).toContain('abc-123');
  });

  it('answers a message sent during a turn before the turn is over', async () => {
    const session = await open(await fake());
    const turn = session.send('long one');
    expect(await session.steer('more')).toBe('now');
    expect(await turn).toEqual({ end: 'done', text: 'echo:more' });
    expect(await session.steer('late')).toBe('next');
    expect(await session.send('again')).toMatchObject({ end: 'done', text: 'echo:again' });
  });

  it('does not take the end of an interrupted turn, or of a message it had not read, for the next one', async () => {
    const session = await open(await fake());
    const turn = session.send('slow');
    await vi.waitFor(() => expect(texts()).toContain('part'));
    await session.steer('unread');
    await session.interrupt();
    expect(await turn).toEqual({ end: 'stopped', text: 'part' });
    expect(await session.send('fresh')).toMatchObject({ end: 'done', text: 'echo:fresh' });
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

  it('allows a permission ask that the person accepts', async () => {
    const session = await open(await fake());
    const turn = session.send('ask-allow');
    await vi.waitFor(() => expect(signals.some((signal) => signal.type === 'ask')).toBe(true));
    expect(signals).toContainEqual({ type: 'ask', ask: { id: 'perm-1', kind: 'permission', title: 'Allow Write?', detail: 'Write x' } });
    await session.answer('perm-1', { allow: true });
    expect(await turn).toEqual({ end: 'done', text: 'wrote' });
  });

  it('hands on its questions whole, and can be stopped while it waits', async () => {
    const session = await open(await fake());
    const turn = session.send('question');
    await vi.waitFor(() => expect(signals).toContainEqual({ type: 'ask', ask: { id: 'q-1', kind: 'question', title: 'Red or blue?', questions: [{ header: 'Colour', question: 'Red or blue?', options: [{ label: 'Red', description: 'Warm' }, { label: 'Blue' }] }] } }));
    await session.interrupt();
    expect((await turn).end).toBe('stopped');
    expect(await session.send('Blue')).toMatchObject({ end: 'done', text: 'echo:Blue' });
  });

  it('refuses a permission ask with the reason the person gives', async () => {
    const session = await open(await fake());
    const turn = session.send('ask-refuse');
    await vi.waitFor(() => expect(signals.some((signal) => signal.type === 'ask')).toBe(true));
    await session.answer('perm-1', { allow: false, text: 'no thanks' });
    expect(await turn).toEqual({ end: 'done', text: 'refused: no thanks' });
  });

  it('resolves a turn when the program exits in the middle of it', async () => {
    const session = await open(await fake());
    const turn = await session.send('die now');
    expect(turn.end).toBe('failed');
    expect(turn.cause).toBe('other');
  });

  it('reports signed out from its own status and as the cause of a failed turn', async () => {
    vi.stubEnv('FAKE_CLAUDE_SIGNED_OUT', '1');
    const agent = await fake();
    const status = await agent.status();
    expect(status).toMatchObject({ installed: true, signedIn: false, version: '2.1.304' });
    expect(JSON.stringify(status)).not.toContain('person@example.com');
    const session = await open(agent);
    expect(await session.send('auth now')).toMatchObject({ end: 'failed', cause: 'signed_out' });
  });

  it('gives the exact flags for full, guarded and readOnly', () => {
    expect(claudeArgs({ access: 'full' })).toEqual([
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--replay-user-messages',
      '--permission-mode', 'bypassPermissions', '--allow-dangerously-skip-permissions', '--permission-prompt-tool', 'stdio',
    ]);
    expect(claudeArgs({ access: 'guarded' }).slice(8)).toEqual(['--permission-mode', 'auto', '--permission-prompt-tool', 'stdio']);
    expect(claudeArgs({ access: 'full', readOnly: true }).slice(8)).toEqual(['--permission-mode', 'plan', '--permission-prompt-tool', 'stdio']);
    expect(claudeArgs({ access: 'guarded', model: 'sonnet', effort: 'high', resume: 'x' }).slice(8)).toEqual([
      '--permission-mode', 'auto', '--permission-prompt-tool', 'stdio', '--model', 'sonnet', '--effort', 'high', '--resume', 'x',
    ]);
  });

  it('starts the program with the flags for the chosen access', async () => {
    await open(await fake(), { access: 'guarded' });
    const flags: string[] = (await readLog())[0]?.flags ?? [];
    expect(flags).toEqual(expect.arrayContaining(['--permission-mode', 'auto', '--permission-prompt-tool', 'stdio']));
    expect(flags).not.toContain('bypassPermissions');
  });

  it('starts without any key, and without the parent session marker', async () => {
    vi.stubEnv('OPENAI_API_KEY', 'sk-test-0123456789abcdef0123');
    vi.stubEnv('CLAUDECODE', '1');
    vi.stubEnv('CLAUDE_CODE_ENTRYPOINT', 'cli');
    await open(await fake());
    const env = (await readLog())[0]?.env as Record<string, string | null>;
    expect(env.OPENAI_API_KEY).toBeNull();
    expect(env.CLAUDECODE ?? '').toBe('');
    expect(env.CLAUDE_CODE_ENTRYPOINT).toBeNull();
  });

  it('ignores lines it does not know and still finishes the turn', async () => {
    const session = await open(await fake());
    expect(await session.send('noise here')).toEqual({ end: 'done', text: 'still fine' });
  });

  it('reads a rate limit the stream reports, and no allowance from an answer it does not know', async () => {
    const agent = await fake();
    const session = await open(agent);
    await session.send('rate now');
    expect(signals).toContainEqual({
      type: 'allowance',
      allowance: { windows: [{ name: '5 hours', usedPercent: 42, resetsAt: 1900000000000 }], readAt: expect.any(Number) },
    });
    expect(await agent.allowance()).toBeNull();
  });

  it('reads the allowance from the answer to /usage', () => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    const now = new Date(2026, 11, 27, 23, 0).getTime();
    const result = `You are using your subscription\n\nCurrent session: 26% used · resets Dec 28 at 12am (${zone})\nCurrent week (all models): 10% used · resets Jan 3, 2027 at 2:30pm (${zone})\nCurrent week (Fable): 0% used · resets Jan 3 at 2pm (Mars/Base)\n\nWhat's contributing: 90% used`;
    expect(readClaudeUsage(JSON.stringify({ result }), 'max', now)).toEqual({
      plan: 'max',
      readAt: now,
      windows: [
        { name: '5 hours', usedPercent: 26, resetsAt: new Date(2026, 11, 28, 0, 0).getTime() },
        { name: 'Week', usedPercent: 10, resetsAt: new Date(2027, 0, 3, 14, 30).getTime() },
        { name: 'Week (Fable)', usedPercent: 0 },
      ],
    });
    expect(readClaudeUsage('not json', undefined, now)).toBeNull();
    expect(readClaudeUsage(JSON.stringify({ result: 'Not signed in' }), undefined, now)).toBeNull();
  });

  it('lists the models the program reports at start', async () => {
    expect(await (await fake()).models()).toEqual([{ id: 'sonnet', name: 'Sonnet' }]);
  });

  it('maps only structured fields to a cause', () => {
    expect(claudeCause('authentication_failed')).toBe('signed_out');
    expect(claudeCause('rate_limit')).toBe('allowance_used');
    expect(claudeCause('overloaded')).toBe('outage');
    expect(claudeCause('unknown')).toBe('other');
    expect(claudeCause(undefined)).toBe('other');
    expect(readClaudeSignIn('{"loggedIn":true,"subscriptionType":"max","email":"x@y.z"}')).toEqual({ loggedIn: true, subscriptionType: 'max' });
    expect(readClaudeSignIn('not json')).toEqual({ loggedIn: null, subscriptionType: null });
    expect(claudeAllowance({ rateLimitType: 'overage', utilization: 3 }, undefined, 1)?.windows[0]?.usedPercent).toBe(100);
  });
});

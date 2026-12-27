// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acpAgent, readQuota, readToolCall } from '../acp';
import { ACP_PROGRAMS, type AcpProgram } from '../acpPrograms';
import { ACP_AGENTS, agentName, asOutsideAgent, type OutsideOpen, type OutsideSession, type OutsideSignal } from '../types';

/** A stand-in agent: answers as the protocol says, does what the message names, and logs what it was sent. */
const FAKE = `
import { appendFileSync } from 'node:fs';
import readline from 'node:readline';
const env = process.env;
const log = (entry) => appendFileSync(env.FAKE_LOG, JSON.stringify(entry) + '\\n');
const out = (value) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...value }) + '\\n');
const argv = process.argv.slice(2);
if (argv[0] === 'status') { process.stdout.write(env.FAKE_STATUS ?? 'Logged in'); process.exit(0); }
log({ argv, pid: process.pid });
let next = 100, prompt = null, session = 's-1';
const waiting = new Map();
const ask = (method, params) => new Promise((resolve) => { const id = next++; waiting.set(id, resolve); out({ id, method, params }); });
const update = (value) => out({ method: 'session/update', params: { sessionId: session, update: value } });
const says = (text, more) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, ...more });
const end = (stopReason = 'end_turn', more = {}) => { const id = prompt; prompt = null; out({ id, result: { stopReason, ...more } }); };
const options = [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }, { optionId: 'n', name: 'Reject', kind: 'reject_once' }];
let model = env.FAKE_MODEL ?? 'small';
const config = () => [
  { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'agent', options: [{ value: 'agent', name: 'Agent' }, { value: 'plan', name: 'Plan' }] },
  { id: 'm', name: 'Model', category: 'model', type: 'select', currentValue: model, options: [{ group: 'g', name: 'G', options: [{ value: 'small', name: 'Small' }, { value: 'large', name: 'Large' }] }] },
  ...(model === 'large' ? [{ id: 't', name: 'Thinking', category: 'thought_level', type: 'select', currentValue: 'low', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] : []),
];
const old = { modes: { currentModeId: 'agent', availableModes: [{ id: 'https://x.invalid/modes#agent', name: 'A' }, { id: 'https://x.invalid/modes#plan', name: 'B' }] }, models: { currentModelId: 'one', availableModels: [{ modelId: 'one', name: 'One' }, { modelId: 'two', name: 'Two' }] } };
const choices = () => (env.FAKE_OLD ? old : { configOptions: config() });
const does = {
  basic() {
    update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } });
    says('Hello '); says('there');
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Edit a.ts', kind: 'edit', status: 'pending' });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress', content: [{ type: 'diff', path: '/p/a.ts', oldText: 'a', newText: 'b' }] });
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed', rawOutput: { output: 'ok' } });
    says('Done.');
    end('end_turn', { usage: { totalTokens: 30, inputTokens: 20, outputTokens: 8, thoughtTokens: 2, cachedReadTokens: 5 } });
  },
  plan() { update({ sessionUpdate: 'plan', entries: [{ content: 'Read it', priority: 'high', status: 'completed' }, { content: 'Fix it', priority: 'medium', status: 'in_progress' }, { content: 'Test it', priority: 'low', status: 'pending' }] }); end(); },
  badplan() { update({ sessionUpdate: 'plan', entries: [{ content: 'Read it', priority: 'high', status: 'completed' }, { content: 'Fix it', priority: 'medium', status: 'waiting' }] }); update({ sessionUpdate: 'plan', entries: 'none' }); end(); },
  total() { update({ sessionUpdate: 'usage_update', used: 1, size: 9, cumulativeUsage: { totalTokens: 30, inputTokens: 20, outputTokens: 10 } }); end(); },
  more() { update({ sessionUpdate: 'usage_update', used: 1, size: 9, cumulativeUsage: { totalTokens: 45, inputTokens: 30, outputTokens: 15 } }); end(); },
  async allow() {
    update({ sessionUpdate: 'tool_call', toolCallId: 't2', title: '\`rm x\`', kind: 'execute', status: 'pending' });
    const got = await ask('session/request_permission', { sessionId: session, toolCall: { toolCallId: 't2' }, options });
    log({ got }); says(JSON.stringify(got.outcome)); end();
  },
  async question() { log({ got: await ask('cursor/ask_question', { toolCallId: 'q', title: 'Pick', questions: [{ id: 'a', prompt: 'Which?', options: [{ id: '1', label: 'Red' }, { id: '2', label: 'Blue' }], allowMultiple: false }] }) }); },
  async form() { log({ got: await ask('elicitation/create', { sessionId: session, mode: 'form', message: 'Name it', requestedSchema: { type: 'object', properties: { size: { type: 'string', title: 'Size', oneOf: [{ const: 's', title: 'Small' }, { const: 'l', title: 'Large' }] } } } }) }); },
  async unknown() { log({ got: await ask('fs/read_text_file', { path: '/etc/passwd' }) }); end(); },
  hang() { says('start'); update({ sessionUpdate: 'tool_call', toolCallId: 't3', title: 'Wait', kind: 'execute', status: 'in_progress' }); },
  deaf() { env.DEAF = '1'; says('start'); },
  crash() { process.stderr.write('out of luck\\n', () => process.exit(3)); },
  quota() { const id = prompt; prompt = null; out({ id, error: { code: -32003, message: 'Quota exceeded', data: 'Your plan is used up.' } }); },
  refuse() { end('refusal'); },
  junk() { process.stdout.write('not json\\n'); out({ method: 'odd/thing', params: {} }); update({ sessionUpdate: 'new_kind' }); update({ sessionUpdate: 'tool_call_update' }); says('fine'); end(); },
};
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (!msg.method) { waiting.get(msg.id)?.(msg.result ?? { error: msg.error }); waiting.delete(msg.id); return; }
  log({ method: msg.method, params: msg.params });
  const reply = (result) => out({ id: msg.id, result });
  const fail = (code, message) => out({ id: msg.id, error: { code, message } });
  if (msg.method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: env.FAKE_RESUME ? { resume: {}, close: {} } : {}, ...(env.FAKE_QUOTA ? { quota: {} } : {}) }, authMethods: [{ id: 'held', name: 'Held' }, { id: 'browser', name: 'Browser' }], agentInfo: { name: 'fake', version: '7.1' } });
  else if (msg.method === 'authenticate') reply({});
  else if (msg.method === 'session/new') env.FAKE_SIGNED_OUT ? fail(-32000, 'Authentication required') : reply({ sessionId: session, ...choices() });
  else if (msg.method === 'session/load' || msg.method === 'session/resume') {
    if (msg.params.sessionId === 'gone') return fail(-32002, 'not found');
    session = msg.params.sessionId; says('an old answer'); if (env.FAKE_SPENT) update({ sessionUpdate: 'usage_update', used: 1, size: 9, cumulativeUsage: { totalTokens: 30, inputTokens: 20, outputTokens: 10 } }); reply(choices());
  } else if (msg.method === 'session/set_config_option') { if (msg.params.configId === 'm') model = msg.params.value; reply({ configOptions: config() }); }
  else if (msg.method === 'session/prompt') { prompt = msg.id; does[msg.params.prompt[0].text](); }
  else if (msg.method === 'session/cancel') { if (!env.DEAF && prompt !== null) end('cancelled'); }
  else if (msg.method === 'quota/status') reply({ pools: [{ poolId: 'p', meters: [{ meterId: 'w', label: 'Week', usedPercent: 41.6, resetsAt: '2026-12-30T00:00:00Z' }] }] });
  else if (msg.id !== undefined) reply({});
});
`;

let dir = '';
let sessions: OutsideSession[] = [];
const program: AcpProgram = { id: 'cursor', name: 'Fake', programs: ['fake'], leadArgs: ['--trust'], fullArgs: ['--yolo'], args: ['acp'], signIn: 'fake login', held: ['held'], signedInCheck: { args: ['status'], notWhen: 'Not logged in' } };
const agent = () => acpAgent(program, { command: process.execPath, lead: [path.join(dir, 'fake.mjs')] });

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'acp-'));
  await writeFile(path.join(dir, 'fake.mjs'), FAKE);
  vi.stubEnv('FAKE_LOG', path.join(dir, 'log'));
  vi.stubEnv('CODOPTIC_STATE_DIR', path.join(dir, 'state'));
});
afterEach(async () => {
  await Promise.all(sessions.map((session) => session.close()));
  sessions = [];
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

type Logged = { argv?: string[]; method?: string; params?: Record<string, unknown>; got?: unknown };
const logged = async (): Promise<Logged[]> => (await readFile(path.join(dir, 'log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as Logged);

async function open(more: Partial<OutsideOpen> = {}) {
  const signals: OutsideSignal[] = [];
  const session = await agent().open({ cwd: dir, access: 'guarded', onSignal: (signal) => signals.push(signal), ...more });
  sessions.push(session);
  return { session, signals, of: <T extends OutsideSignal['type']>(type: T) => signals.filter((signal): signal is Extract<OutsideSignal, { type: T }> => signal.type === type) };
}
const until = async (test: () => boolean) => vi.waitFor(() => expect(test()).toBe(true), { timeout: 4_000 });

describe('an agent that speaks the Agent Client Protocol', () => {
  it('shows its plan as a whole list each time, with done and open items; a list with an item it does not read is not shown', async () => {
    const { session, of } = await open();
    expect(await session.send('plan')).toEqual({ end: 'done', text: '' });
    expect(of('todos')).toEqual([{ type: 'todos', items: [{ text: 'Read it', state: 'done' }, { text: 'Fix it', state: 'in_progress' }, { text: 'Test it', state: 'pending' }] }]);
    expect(await session.send('badplan')).toEqual({ end: 'done', text: '' });
    expect(of('todos')).toHaveLength(1);
    expect(of('tool_start')).toEqual([]);
  });

  it('starts, signs in with what it holds, and works a turn: words, thoughts, a step and what it used', async () => {
    const { session, of } = await open();
    expect(await session.send('basic')).toEqual({ end: 'done', text: 'Done.' });
    expect(of('session')).toEqual([{ type: 'session', id: 's-1' }]);
    expect(of('text')).toEqual([{ type: 'text', text: 'Hello ', newMessage: true }, { type: 'text', text: 'there' }, { type: 'text', text: 'Done.', newMessage: true }]);
    expect(of('reasoning')[0]?.text).toBe('hmm');
    // Told once its arguments are known, not when it is announced.
    expect(of('tool_start')).toEqual([{ type: 'tool_start', id: 't1', tool: 'edit', input: { file_path: '/p/a.ts', old_string: 'a', new_string: 'b' } }]);
    expect(of('tool_end')).toEqual([{ type: 'tool_end', id: 't1', output: 'ok', failed: false }]);
    expect(of('usage')[0]?.usage).toEqual({ model: 'small', inputTokens: 20, outputTokens: 10, cachedTokens: 5 });
    const log = await logged();
    expect(log[0]?.argv).toEqual(['--trust', 'acp']);
    expect(log.find((item) => item.method === 'authenticate')?.params?.methodId).toBe('held');
  });

  it('counts a running total once', async () => {
    const { session, of } = await open();
    await session.send('total');
    await session.send('more');
    expect(of('usage').map(({ usage }) => [usage.inputTokens, usage.outputTokens])).toEqual([[20, 10], [10, 5]]);
  });

  it('does not count again what an earlier conversation had used', async () => {
    vi.stubEnv('FAKE_SPENT', '1');
    const { session, of } = await open({ resume: 's-9' });
    await session.send('more');
    expect(of('usage').map(({ usage }) => [usage.inputTokens, usage.outputTokens])).toEqual([[10, 5]]);
  });

  it('chooses the model, then the thinking that model offers', async () => {
    await open({ model: 'large', effort: 'high' });
    expect((await logged()).filter((item) => item.method === 'session/set_config_option').map((item) => [item.params?.configId, item.params?.value])).toEqual([['m', 'large'], ['t', 'high']]);
  });

  it('knows the older way to offer models and modes', async () => {
    vi.stubEnv('FAKE_OLD', '1');
    await open({ model: 'two', readOnly: true });
    const log = await logged();
    expect(log.find((item) => item.method === 'session/set_model')?.params?.modelId).toBe('two');
    expect(log.find((item) => item.method === 'session/set_mode')?.params?.modeId).toBe('https://x.invalid/modes#plan');
  });

  it('asks the person for a step, and takes the answer back', async () => {
    for (const allow of [true, false]) {
      const { session, of } = await open();
      const turn = session.send('allow');
      await until(() => of('ask').length > 0);
      expect(of('ask')[0]?.ask).toMatchObject({ kind: 'permission', detail: 'rm x' });
      await session.answer(of('ask')[0]!.ask.id, { allow });
      expect((await turn).text).toContain(allow ? '"optionId":"y"' : '"optionId":"n"');
    }
  });

  it('never asks under Full Access, and never allows a change when only reading', async () => {
    const full = await open({ access: 'full' });
    expect((await full.session.send('allow')).text).toContain('"optionId":"y"');
    const reading = await open({ access: 'full', readOnly: true });
    expect((await reading.session.send('allow')).text).toContain('"optionId":"n"');
    expect([...full.of('ask'), ...reading.of('ask')]).toEqual([]);
    expect((await logged())[0]?.argv).toEqual(['--trust', '--yolo', 'acp']);
  });

  it('puts its questions to the person, in Cursor’s way and in the protocol’s', async () => {
    const { session, of } = await open();
    const first = session.send('question');
    await until(() => of('ask').length === 1);
    expect(of('ask')[0]?.ask).toMatchObject({ kind: 'question', questions: [{ question: 'Which?', options: [{ label: 'Red' }, { label: 'Blue' }] }] });
    await session.interrupt();
    expect((await first).end).toBe('stopped');
    const second = session.send('form');
    await until(() => of('ask').length === 2);
    expect(of('ask')[1]?.ask).toMatchObject({ kind: 'question', questions: [{ header: 'Size', options: [{ label: 'Small' }, { label: 'Large' }] }] });
    await session.interrupt();
    expect((await second).end).toBe('stopped');
  });

  it('answers a request it does not offer with an error, not with silence', async () => {
    const { session } = await open();
    expect((await session.send('unknown')).end).toBe('done');
    expect((await logged()).find((item) => item.got)?.got).toMatchObject({ error: { code: -32601 } });
  });

  it('stops a turn, closes its open step, and takes the next message', async () => {
    const { session, of } = await open();
    const turn = session.send('hang');
    await until(() => of('tool_start').length > 0);
    await session.interrupt();
    expect(await turn).toEqual({ end: 'stopped', text: 'start' });
    expect(of('tool_end')).toEqual([{ type: 'tool_end', id: 't3', output: '', failed: true }]);
    expect((await session.send('junk')).text).toBe('fine');
  });

  it('ends a program that does not stop when told to', async () => {
    const { session, of } = await open();
    const turn = session.send('deaf');
    await until(() => of('text').length > 0);
    await session.interrupt();
    expect((await turn).end).toBe('stopped');
    expect((await session.send('basic')).end).toBe('failed');
  }, 15_000);

  it('says why a turn failed', async () => {
    const { session } = await open();
    expect(await session.send('quota')).toEqual({ end: 'failed', text: 'Your plan is used up.', cause: 'allowance_used' });
    expect((await session.send('refuse')).end).toBe('failed');
    expect((await session.send('crash')).text).toContain('out of luck');
  });

  it('goes on with a conversation without showing it again, and begins anew when it is gone', async () => {
    for (const resume of ['', '1']) {
      vi.stubEnv('FAKE_RESUME', resume);
      const { of } = await open({ resume: 's-9' });
      expect(of('session')[0]?.id).toBe('s-9');
      expect(of('text')).toEqual([]);
    }
    expect((await open({ resume: 'gone' })).of('session')[0]?.id).toBe('s-1');
    const methods = (await logged()).map((item) => item.method);
    expect(methods).toContain('session/load');
    expect(methods).toContain('session/resume');
  });

  it('tells its state, models and allowance from one start', async () => {
    vi.stubEnv('FAKE_QUOTA', '1');
    vi.stubEnv('FAKE_MODEL', 'large');
    const one = agent();
    expect(await one.status()).toEqual({ installed: true, version: '7.1', signedIn: true, signInCommand: 'fake login' });
    expect(await one.models()).toEqual([{ id: 'large', name: 'Large' }, { id: 'small', name: 'Small' }]);
    expect((await one.allowance())?.windows).toEqual([{ name: 'Week', usedPercent: 42, resetsAt: Date.parse('2026-12-30T00:00:00Z') }]);
    expect((await logged()).filter((item) => item.argv).length).toBe(1);
  });

  it('knows when nobody is signed in, by its own command or from the session it refuses', async () => {
    vi.stubEnv('FAKE_STATUS', 'Not logged in');
    expect((await agent().status()).signedIn).toBe(false);
    vi.stubEnv('FAKE_STATUS', '');
    vi.stubEnv('FAKE_SIGNED_OUT', '1');
    expect(await agent().status()).toMatchObject({ installed: true, signedIn: false, signInCommand: 'fake login' });
    await expect(open()).rejects.toThrow('Authentication required');
  });

  it('does not call it signed in when it opens a conversation for anyone', async () => {
    const open = acpAgent({ ...program, held: undefined, signedInCheck: undefined }, { command: process.execPath, lead: [path.join(dir, 'fake.mjs')] });
    expect(await open.status()).toMatchObject({ installed: true, signedIn: null });
  });

  it('is not installed when its program is not there', async () => {
    const absent = acpAgent({ ...program, programs: ['no-such-agent-here'] });
    expect(await absent.status()).toMatchObject({ installed: false, signedIn: null });
    expect(await absent.models()).toEqual([]);
  });
});

describe('what is read from the protocol', () => {
  it('names steps as Codoptic does', () => {
    expect(readToolCall({ kind: 'execute', title: '`npm test`' }).input).toEqual({ command: 'npm test' });
    expect(readToolCall({ kind: 'edit', content: [{ type: 'diff', path: 'n.ts', oldText: null, newText: 'x' }] })).toMatchObject({ tool: 'write', input: { file_path: 'n.ts', content: 'x' } });
    expect(readToolCall({ kind: 'edit', content: [{ type: 'diff', path: 'a', oldText: '1', newText: '2' }, { type: 'diff', path: 'b', oldText: '1', newText: '2' }] }).input).toEqual({ paths: ['a', 'b'] });
    expect(readToolCall({ kind: 'read', locations: [{ path: '/p/a.ts' }] })).toMatchObject({ tool: 'read', input: { file_path: '/p/a.ts' } });
    expect(readToolCall({ title: 'Something new' })).toMatchObject({ tool: 'Something new', output: '' });
  });

  it('gives no allowance when nothing says how much is used', () => {
    expect(readQuota({ pools: [{ poolId: 'p', meters: [{ meterId: 'm', remaining: 4 }] }] }, 1)).toBeNull();
    expect(readQuota({ pools: [{ poolId: 'p', meters: [{ meterId: 'm', used: 5, limit: 20 }] }] }, 1)?.windows[0]?.usedPercent).toBe(25);
  });

  it('has a program for every one of them, and takes only well-made ids', () => {
    for (const id of ACP_AGENTS) expect(ACP_PROGRAMS[id]).toMatchObject({ id, name: agentName(id) });
    expect(asOutsideAgent('own:my-agent')).toBe('own:my-agent');
    for (const bad of ['own:', 'own:../x', 'own:A b', 'codoptic', 'nope', 3, undefined]) expect(asOutsideAgent(bad)).toBeUndefined();
    expect(agentName('own:my-agent')).toBe('My agent');
  });
});

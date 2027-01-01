// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { disableTerminalApproval, enableTerminalApproval, terminalApprovalFile } from '../../../security/terminalApproval';
import { EXIT } from '../exec';
import { completionScript } from '../completion';
import { followRun, handleTypedLine, outcomeOf, renderEvent, FollowState, type FollowIO } from '../follow';
import { RunClient, RunCommandError, type BoardRun } from '../runClient';
import { answerText, parseRunArgs, runRunCommand, type RunCommandDeps } from '../runCommands';
import { resolveRun, runsJson, selectRuns, shortRunId } from '../runsView';
import { colourOn, makeStyle, stripControl, clip } from '../terminalSafe';

// The run routes are answered by a route fake that returns the shapes the real route files return (board, run, stream,
// steer, cancel, tool-call decisions). inProcessFetch.ts answers only the exec routes, so it cannot stand in here.

const NOW = 1_800_000_000_000;
const RUN = 'run:1767000000000:ab12cd3e';
const OLD = 'run:1766000000000:zz99yy88';

function run(over: Partial<BoardRun> & { runId: string }): BoardRun {
  return { sessionId: 's1', projectRoot: '/work/app', projectName: 'app', name: 'Fix login', title: 'Fix login', mode: 'code', state: 'working', startedAt: NOW - 60_000, updatedAt: NOW - 1_000, live: true, approvals: [], ...over };
}

const LIVE = run({ runId: RUN });
const APPROVAL = { id: 'call-9', tool: 'run_command', input: 'rm -rf build', forRun: 'action' as const, atMac: false };

interface Call {
  method: string;
  path: string;
  body: unknown;
  headers: Record<string, string>;
}

type Reply = Response | (() => Response);

/** A route fake: each route name gets one reply, or a queue of replies in order. Every request is recorded. */
function fakeServer(replies: Record<string, Reply | Reply[]>) {
  const calls: Call[] = [];
  const fetchFn = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    const path = decodeURIComponent(url.pathname);
    calls.push({ method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined, headers });
    const key = `${method} ${path}`;
    const reply = replies[key];
    if (!reply) return Response.json({ error: `no route ${key}` }, { status: 404 });
    const next = Array.isArray(reply) ? reply.shift() : reply;
    if (!next) throw new Error(`no more replies for ${key}`);
    return typeof next === 'function' ? next() : next.clone();
  }) as typeof fetch;
  return { fetch: fetchFn, calls };
}

const board = (runs: BoardRun[]) => Response.json({ runs, comparisons: [], reviews: [], slots: { used: 0, limit: 4 } });

function sse(frames: Array<{ seq: number; type: string; payload?: Record<string, unknown> }>, close = true): Response {
  const body = frames.map((frame) => `id: ${frame.seq}\ndata: ${JSON.stringify({ type: frame.type, runId: RUN, sequence: frame.seq, payload: frame.payload ?? {} })}\n\n`).join('');
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(body));
      if (close) controller.close();
    },
  });
  return new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } });
}

function deps(server: ReturnType<typeof fakeServer>, over: Partial<RunCommandDeps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const continueConversation = vi.fn(async () => EXIT.ok);
  const made: RunCommandDeps = {
    client: new RunClient({ baseUrl: 'http://127.0.0.1:3000', fetch: server.fetch, headers: () => ({}) }),
    cwd: '/work/app',
    now: () => NOW,
    stdout: (text) => void out.push(text),
    stderr: (text) => void err.push(text),
    style: makeStyle(false),
    interactive: false,
    ask: async () => null,
    readStdin: async () => '',
    signal: new AbortController().signal,
    sleep: async () => {},
    continueConversation,
    followIO: (style, interactive): FollowIO => ({ write: (text) => void out.push(text), note: (text) => void err.push(text), style, interactive }),
    ...over,
  };
  return { deps: made, out, err, continueConversation };
}

describe('terminal safety', () => {
  it('removes title, cursor and colour sequences and carriage returns, keeping lines and tabs', () => {
    expect(stripControl('a\u001b[31mred\u001b[0m\r\u001b]2;title\u0007ok\u0008')).toBe('aredok');
    expect(stripControl('x\n\ty\u001bc')).toBe('x\n\ty');
  });

  it('clips to one line', () => {
    expect(clip('one\n\ntwo \u001b[2J three', 9)).toBe('one two …');
  });

  it('colours only on a terminal and never with NO_COLOR', () => {
    expect(colourOn(true, {})).toBe(true);
    expect(colourOn(true, { NO_COLOR: '1' })).toBe(false);
    expect(colourOn(false, {})).toBe(false);
    expect(makeStyle(false).red('x')).toBe('x');
  });
});

describe('naming a run', () => {
  it('shortens an id as git does and resolves a unique start', () => {
    expect(shortRunId(RUN)).toBe('ab12cd3');
    expect(resolveRun([LIVE, run({ runId: OLD })], 'ab1').runId).toBe(RUN);
    expect(resolveRun([LIVE], RUN).runId).toBe(RUN);
  });

  it('lists the matches when a start is ambiguous, and fails when nothing matches', () => {
    const twins = [run({ runId: 'run:1:abc1111' }), run({ runId: 'run:2:abc2222' })];
    expect(() => resolveRun(twins, 'abc')).toThrow(/matches 2 runs/);
    expect(() => resolveRun(twins, 'zzz')).toThrow(/No run starts with/);
  });

  it('refuses text that is not an id', () => {
    expect(() => resolveRun([LIVE], 'a\u001b[2J')).toThrow(RunCommandError);
  });
});

describe('codoptic runs', () => {
  it('orders the runs that need a person first, then the going ones, then the finished of the last day', () => {
    const waiting = run({ runId: 'run:1:waiting11', approvals: [APPROVAL] });
    const done = run({ runId: 'run:2:done2222', live: false, state: 'done', endedAt: NOW - 3_600_000 });
    const stale = run({ runId: 'run:3:stale333', live: false, state: 'done', endedAt: NOW - 3 * 86_400_000 });
    expect(selectRuns([done, stale, LIVE, waiting], NOW).map((item) => item.runId)).toEqual([waiting.runId, LIVE.runId, done.runId]);
  });

  it('prints one line per run and says what it waits for', async () => {
    const server = fakeServer({ 'GET /api/code-space/board': board([run({ runId: RUN, approvals: [APPROVAL] })]) });
    const { deps: d, out } = deps(server);
    expect(await runRunCommand('runs', [], d)).toBe(EXIT.ok);
    expect(out.join('')).toContain('Needs you');
    expect(out.join('')).toContain('ab12cd3');
    expect(out.join('')).toContain('codoptic approve ab12cd3');
  });

  it('prints JSON with every run string stripped of control sequences', async () => {
    const hostile = run({ runId: RUN, name: 'Fix\u001b]0;pwned\u0007 login', projectName: 'app\u001b[2J' });
    const server = fakeServer({ 'GET /api/code-space/board': board([hostile]) });
    const { deps: d, out } = deps(server);
    await runRunCommand('runs', ['--json'], d);
    expect(out.join('')).not.toContain('\u001b');
    expect(JSON.parse(out.join(''))[0]).toMatchObject({ shortId: 'ab12cd3', state: 'working', name: 'Fix login' });
    expect(runsJson([hostile], NOW)).toHaveLength(1);
  });

  it('prints only short ids with --ids, for completion', async () => {
    const server = fakeServer({ 'GET /api/code-space/board': board([LIVE]) });
    const { deps: d, out } = deps(server);
    await runRunCommand('runs', ['--ids'], d);
    expect(out.join('')).toBe('ab12cd3\n');
  });

  it('says what to do when no server answers', async () => {
    const dead = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    const { deps: d } = deps({ fetch: dead, calls: [] });
    d.client = new RunClient({ baseUrl: 'http://127.0.0.1:3000', fetch: dead, headers: () => ({}) });
    await expect(runRunCommand('runs', [], d)).rejects.toMatchObject({ exitCode: EXIT.connection, message: expect.stringContaining('npm run dev') });
  });
});

describe('codoptic follow', () => {
  it('prints words, tool calls and results, strips the run\'s control sequences and ends with exit 0', async () => {
    const stream = sse([
      { seq: 1, type: 'message.assistant.delta', payload: { text: 'Hello ' } },
      { seq: 2, type: 'message.assistant.delta', payload: { text: '\u001b]0;pwned\u0007world' } },
      { seq: 3, type: 'tool.started', payload: { tool: 'run_command', input: { command: 'npm test' } } },
      { seq: 4, type: 'tool.completed', payload: { tool: 'run_command' } },
      { seq: 5, type: 'run.completed', payload: { summary: 'All green' } },
    ]);
    const server = fakeServer({ 'GET /api/code-space/board': board([LIVE]), [`GET /api/code-space/runs/${RUN}/stream`]: stream });
    const { deps: d, out } = deps(server);
    expect(await runRunCommand('follow', [RUN], d)).toBe(EXIT.ok);
    const text = out.join('');
    expect(text).toContain('Hello world');
    expect(text).toContain('→ run_command npm test');
    expect(text).toContain('✓ run_command');
    expect(text).toContain('Done. All green');
    expect(text).not.toContain('\u001b');
  });

  it('resumes after a dropped stream from the last event it had', async () => {
    const first = sse([{ seq: 1, type: 'message.assistant.delta', payload: { text: 'part one ' } }, { seq: 2, type: 'message.assistant.delta', payload: { text: 'part one. ' } }]);
    const second = sse([{ seq: 3, type: 'run.completed', payload: {} }]);
    const streamPath = `/api/code-space/runs/${RUN}/stream`;
    const server = fakeServer({ 'GET /api/code-space/board': board([LIVE]), [`GET ${streamPath}`]: [first, second] });
    const { deps: d, err } = deps(server);
    const sleeps: number[] = [];
    d.sleep = async (ms) => void sleeps.push(ms);
    expect(await runRunCommand('follow', [RUN], d)).toBe(EXIT.ok);
    const streams = server.calls.filter((call) => call.path === streamPath);
    expect(streams.map((call) => call.headers['Last-Event-ID'])).toEqual([undefined, '2']);
    expect(sleeps).toHaveLength(1);
    expect(err.join('')).toContain('Lost the connection');
  });

  it('gives up after the reconnects run out, and says the run may still be going', async () => {
    const streamPath = `/api/code-space/runs/${RUN}/stream`;
    const broken = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const dead = fakeServer({ 'GET /api/code-space/board': board([LIVE]) });
    const mixed = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (decodeURIComponent(String(input)).includes(streamPath)) return broken(input, init);
      return dead.fetch(input, init);
    }) as typeof fetch;
    const { deps: d } = deps(dead);
    d.client = new RunClient({ baseUrl: 'http://127.0.0.1:3000', fetch: mixed, headers: () => ({}) });
    await expect(followRun({ client: d.client, runId: RUN, io: d.followIO(d.style, false), signal: new AbortController().signal, sleep: async () => {}, maxAttempts: 3 })).rejects.toMatchObject({ exitCode: EXIT.connection, message: expect.stringContaining('may still be going') });
  });

  it('leaves the run going on Ctrl-C and says so', async () => {
    const controller = new AbortController();
    controller.abort();
    const server = fakeServer({ 'GET /api/code-space/board': board([LIVE]) });
    const { deps: d, err } = deps(server, { signal: controller.signal });
    expect(await runRunCommand('follow', [RUN], d)).toBe(EXIT.cancelled);
    expect(err.join('')).toContain('The run keeps going');
  });

  it('ends with exit 3 when a headless follow meets an approval, and names the approval', async () => {
    const stream = sse([{ seq: 1, type: 'tool.approval.required', payload: { tool: 'run_command', toolCallId: 'call-9', input: { command: 'rm -rf build' }, reason: 'Deletes files' } }], false);
    const server = fakeServer({ 'GET /api/code-space/board': board([run({ runId: RUN, approvals: [APPROVAL] })]), [`GET /api/code-space/runs/${RUN}/stream`]: stream });
    const { deps: d, out } = deps(server);
    expect(await runRunCommand('follow', [RUN], d)).toBe(EXIT.approval);
    expect(out.join('')).toContain('Waiting for you: run command');
  });

  it('exits 5 when the run stopped to ask, and shows the questions with numbers', async () => {
    const stream = sse([
      { seq: 1, type: 'tool.started', payload: { tool: 'ask_clarifying_questions', input: { questions: [{ question: 'Which database?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }] } } },
      { seq: 2, type: 'run.completed', payload: {} },
    ]);
    const server = fakeServer({ 'GET /api/code-space/board': board([run({ runId: RUN, live: false, state: 'done' })]), [`GET /api/code-space/runs/${RUN}/stream`]: stream });
    const { deps: d, out } = deps(server);
    expect(await runRunCommand('follow', [RUN], d)).toBe(EXIT.question);
    expect(out.join('')).toContain('1. Postgres');
    expect(out.join('')).toContain(`codoptic answer ab12cd3`);
  });

  it('maps a failed run to exit 1 and a cancelled one to 130', () => {
    const failed = new FollowState();
    renderEvent({ type: 'run.failed', payload: { error: 'Model timed out' } }, failed, { write() {}, note() {}, style: makeStyle(false), interactive: false }, 'ab12cd3');
    expect(outcomeOf(failed, 'ab12cd3')).toMatchObject({ exitCode: EXIT.failed, message: 'Model timed out' });
    const cancelled = new FollowState();
    cancelled.terminal = 'run.cancelled';
    expect(outcomeOf(cancelled, 'ab12cd3').exitCode).toBe(EXIT.cancelled);
    const asked = new FollowState();
    asked.terminal = 'run.completed';
    asked.questions = [{ question: 'Which?', options: [] }];
    expect(outcomeOf(asked, 'ab12cd3').exitCode).toBe(EXIT.question);
  });
});

describe('approving and declining', () => {
  const waitingRun = run({ runId: RUN, approvals: [APPROVAL] });
  // The single-run route answers an approve or decline that names the full id (the board is not read for it).
  const singleRun = () => Response.json({ run: { ...waitingRun, approvals: undefined }, approvals: [APPROVAL] });

  it('refuses to approve from a script unless the id is named', async () => {
    const server = fakeServer({ 'GET /api/code-space/board': board([waitingRun]), [`GET /api/code-space/runs/${RUN}`]: singleRun });
    const { deps: d } = deps(server);
    await expect(runRunCommand('approve', [RUN], d)).rejects.toMatchObject({ exitCode: EXIT.usage });
    await expect(runRunCommand('approve', [RUN, '--yes'], d)).rejects.toMatchObject({ exitCode: EXIT.usage, message: expect.stringContaining('--yes needs') });
    expect(server.calls.some((call) => call.path.endsWith('/approve'))).toBe(false);
  });

  it('approves once when the id is named with --yes, and sends no question', async () => {
    const server = fakeServer({ 'GET /api/code-space/board': board([waitingRun]), [`GET /api/code-space/runs/${RUN}`]: singleRun, 'POST /api/code-space/tool-calls/call-9/approve': Response.json({ toolCallId: 'call-9', resumed: true }) });
    const { deps: d, out } = deps(server);
    expect(await runRunCommand('approve', [RUN, 'call-9', '--yes'], d)).toBe(EXIT.ok);
    expect(server.calls.find((call) => call.path.endsWith('/approve'))?.body).toEqual({ scope: 'once' });
    expect(out.join('')).toContain('Approved: run command');
  });

  it('reads only the named run when an approval names its full id, and not the board', async () => {
    const server = fakeServer({ [`GET /api/code-space/runs/${RUN}`]: singleRun, 'POST /api/code-space/tool-calls/call-9/approve': Response.json({ toolCallId: 'call-9', resumed: true }) });
    const { deps: d, out } = deps(server);
    expect(await runRunCommand('approve', [RUN, 'call-9', '--yes'], d)).toBe(EXIT.ok);
    expect(server.calls.some((call) => call.path === '/api/code-space/board')).toBe(false);
    expect(server.calls.filter((call) => call.path === `/api/code-space/runs/${RUN}`)).toHaveLength(1);
    expect(out.join('')).toContain('Approved: run command');
  });

  it('prints what will happen and asks y/N first; n sends nothing', async () => {
    const stateDir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-cli-ask-'));
    const savedState = process.env.CODOPTIC_STATE_DIR;
    process.env.CODOPTIC_STATE_DIR = stateDir;
    try {
      enableTerminalApproval(terminalApprovalFile());
      const server = fakeServer({ 'GET /api/code-space/board': board([waitingRun]), [`GET /api/code-space/runs/${RUN}`]: singleRun });
      const { deps: d, out } = deps(server, { interactive: true, ask: async () => 'n' });
      expect(await runRunCommand('approve', [RUN], d)).toBe(EXIT.ok);
      expect(out.join('')).toContain('rm -rf build');
      expect(out.join('')).toContain('Once: this one step runs');
      expect(server.calls.some((call) => call.path.endsWith('/approve'))).toBe(false);
    } finally {
      if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
      else process.env.CODOPTIC_STATE_DIR = savedState;
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('with the Settings switch off, approving from a terminal says so before it asks y/N, and sends nothing', async () => {
    const stateDir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-cli-off-'));
    const savedState = process.env.CODOPTIC_STATE_DIR;
    process.env.CODOPTIC_STATE_DIR = stateDir;
    try {
      disableTerminalApproval(terminalApprovalFile());
      const server = fakeServer({ 'GET /api/code-space/board': board([waitingRun]), [`GET /api/code-space/runs/${RUN}`]: singleRun, 'POST /api/code-space/tool-calls/call-9/approve': Response.json({ resumed: true }) });
      const ask = vi.fn(async () => 'y');
      const { deps: d } = deps(server, { interactive: true, ask });
      await expect(runRunCommand('approve', [RUN], d)).rejects.toMatchObject({ exitCode: EXIT.approval, message: expect.stringContaining("Turn on 'Approve from the terminal and editors'") });
      expect(ask).not.toHaveBeenCalled();
      expect(server.calls.some((call) => call.path.endsWith('/approve'))).toBe(false);
    } finally {
      if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
      else process.env.CODOPTIC_STATE_DIR = savedState;
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('asks the page\'s second question for allowing it for the run, and only then sends the session scope', async () => {
    const server = fakeServer({ 'GET /api/code-space/board': board([waitingRun]), [`GET /api/code-space/runs/${RUN}`]: singleRun, 'POST /api/code-space/tool-calls/call-9/approve': Response.json({ resumed: true }) });
    const stateDir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-cli-forrun-'));
    const savedState = process.env.CODOPTIC_STATE_DIR;
    process.env.CODOPTIC_STATE_DIR = stateDir;
    try {
      enableTerminalApproval(terminalApprovalFile());
      const answers = ['y', 'y'];
      const { deps: d } = deps(server, { interactive: true, ask: async () => answers.shift() ?? null });
      expect(await runRunCommand('approve', [RUN, 'call-9', '--for-run'], d)).toBe(EXIT.ok);
      expect(server.calls.find((call) => call.path.endsWith('/approve'))?.body).toEqual({ scope: 'session' });
    } finally {
      if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
      else process.env.CODOPTIC_STATE_DIR = savedState;
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it('refuses a step that needs the Mac, and a step that cannot be allowed for a run', async () => {
    const macRun = run({ runId: RUN, approvals: [{ ...APPROVAL, atMac: true }] });
    const server = fakeServer({ 'GET /api/code-space/board': board([macRun]), [`GET /api/code-space/runs/${RUN}`]: () => Response.json({ run: { ...macRun, approvals: undefined }, approvals: macRun.approvals }) });
    const { deps: d } = deps(server, { interactive: true, ask: async () => 'y' });
    await expect(runRunCommand('approve', [RUN, 'call-9', '--yes'], d)).rejects.toMatchObject({ exitCode: EXIT.usage, message: expect.stringContaining('your Mac') });
    const noRun = run({ runId: RUN, approvals: [{ ...APPROVAL, forRun: 'no' }] });
    const other = fakeServer({ 'GET /api/code-space/board': board([noRun]) });
    const second = deps(other);
    await expect(runRunCommand('approve', [RUN, 'call-9', '--for-run', '--yes'], second.deps)).rejects.toMatchObject({ exitCode: EXIT.usage });
    expect(server.calls.some((call) => call.path.endsWith('/approve'))).toBe(false);
  });

  it('refuses to approve a trust or MCP server question from a terminal: it is answered in Codoptic (V4 point 2)', async () => {
    const trustRun = run({ runId: RUN, approvals: [{ ...APPROVAL, tool: 'trust_workspace', atMac: false, inCodoptic: true, forRun: 'no' as const }] });
    const server = fakeServer({ 'GET /api/code-space/board': board([trustRun]), [`GET /api/code-space/runs/${RUN}`]: () => Response.json({ run: { ...trustRun, approvals: undefined }, approvals: trustRun.approvals }) });
    const { deps: d } = deps(server, { interactive: true, ask: async () => 'y' });
    await expect(runRunCommand('approve', [RUN, 'call-9', '--yes'], d)).rejects.toMatchObject({ exitCode: EXIT.usage, message: expect.stringContaining('answered in Codoptic') });
    expect(server.calls.some((call) => call.path.endsWith('/approve'))).toBe(false);
  });

  it('declines with the reason given', async () => {
    const server = fakeServer({ 'GET /api/code-space/board': board([waitingRun]), [`GET /api/code-space/runs/${RUN}`]: singleRun, 'POST /api/code-space/tool-calls/call-9/reject': Response.json({ resumed: true }) });
    const { deps: d, out } = deps(server);
    expect(await runRunCommand('decline', [RUN, '--reason', 'Use the helper'], d)).toBe(EXIT.ok);
    expect(server.calls.find((call) => call.path.endsWith('/reject'))?.body).toEqual({ reason: 'Use the helper' });
    expect(out.join('')).toContain('Declined: run command');
  });
});

describe('stop, send and answer', () => {
  it('reports a run that is not going, without stopping anything', async () => {
    const server = fakeServer({ 'GET /api/code-space/board': board([run({ runId: RUN, live: false, state: 'done' })]) });
    const { deps: d, out } = deps(server);
    expect(await runRunCommand('stop', [RUN], d)).toBe(EXIT.ok);
    expect(out.join('')).toContain('is not running');
    expect(server.calls.some((call) => call.path.endsWith('/cancel'))).toBe(false);
  });

  it('asks before stopping a run that has worked for a while, and needs --yes when nobody can be asked', async () => {
    const old = run({ runId: RUN, startedAt: NOW - 5 * 60_000 });
    const server = fakeServer({ 'GET /api/code-space/board': board([old]), [`POST /api/code-space/runs/${RUN}/cancel`]: Response.json({ aborted: true }) });
    const { deps: d } = deps(server);
    await expect(runRunCommand('stop', [RUN], d)).rejects.toMatchObject({ exitCode: EXIT.usage });
    expect(await runRunCommand('stop', [RUN, '--yes'], d)).toBe(EXIT.ok);
  });

  it('queues a message to a live run, or interrupts with --now', async () => {
    const server = fakeServer({ 'GET /api/code-space/board': board([LIVE]), [`POST /api/code-space/runs/${RUN}/steer`]: [Response.json({ message: { id: 'm1' } }), Response.json({ message: { id: 'm2' } })] });
    const { deps: d } = deps(server);
    await runRunCommand('send', [RUN, 'Add a test'], d);
    await runRunCommand('send', [RUN, 'Stop that', '--now'], d);
    const steers = server.calls.filter((call) => call.path.endsWith('/steer')).map((call) => call.body);
    expect(steers).toEqual([
      { text: 'Add a test', mode: 'queue' },
      { text: 'Stop that', mode: 'interrupt' },
    ]);
  });

  it('reads the words from standard input with -', async () => {
    const server = fakeServer({ 'GET /api/code-space/board': board([LIVE]), [`POST /api/code-space/runs/${RUN}/steer`]: Response.json({ message: { id: 'm1' } }) });
    const { deps: d } = deps(server, { readStdin: async () => 'from stdin\n' });
    await runRunCommand('send', [RUN, '-'], d);
    expect(server.calls.find((call) => call.path.endsWith('/steer'))?.body).toEqual({ text: 'from stdin', mode: 'queue' });
  });

  it('continues a finished conversation with the message', async () => {
    const server = fakeServer({ 'GET /api/code-space/board': board([run({ runId: RUN, live: false, state: 'done' })]) });
    const { deps: d, continueConversation } = deps(server);
    await runRunCommand('send', [RUN, 'More tests please'], d);
    expect(continueConversation).toHaveBeenCalledWith({ sessionId: 's1', projectRoot: '/work/app', mode: 'code', prompt: 'More tests please' });
  });

  it('maps option numbers to the answers the run asked for, and reads them from its events', async () => {
    const asked = sse([
      { seq: 1, type: 'tool.started', payload: { tool: 'ask_clarifying_questions', input: { questions: [{ question: 'Which?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }] } } },
      { seq: 2, type: 'run.completed', payload: {} },
    ]);
    const server = fakeServer({
      'GET /api/code-space/board': board([run({ runId: RUN, live: false, state: 'done' })]),
      [`GET /api/code-space/runs/${RUN}/stream`]: asked,
    });
    const { deps: d, continueConversation, out } = deps(server);
    expect(await runRunCommand('answer', [RUN, '2'], d)).toBe(EXIT.ok);
    expect(continueConversation).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'SQLite' }));
    expect(out.join('')).toBe('');
  });

  it('answers in words as typed, and refuses an option that is not there', () => {
    const questions = [{ question: 'Which?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }];
    expect(answerText(['use', 'Postgres'], questions)).toBe('use Postgres');
    expect(answerText(['1'], questions)).toBe('Postgres');
    expect(() => answerText(['9'], questions)).toThrow(/not one of the choices/);
  });
});

describe('arguments and help', () => {
  it('refuses an unknown option', () => {
    const parsed = parseRunArgs(['--wat']);
    expect(parsed).toBeInstanceOf(RunCommandError);
  });

  it('prints the help of a command with --help and exits 0', async () => {
    const server = fakeServer({});
    const { deps: d, out } = deps(server);
    expect(await runRunCommand('approve', ['--help'], d)).toBe(EXIT.ok);
    expect(out.join('')).toContain('codoptic approve a1b2c3d 9f8e7d6 --yes');
  });
});

describe('completion', () => {
  it('prints a script for each shell that completes the commands and never needs jq', () => {
    for (const shell of ['zsh', 'bash', 'fish'] as const) {
      const script = completionScript(shell);
      expect(script).toContain('decline');
      expect(script).toContain('runs --ids');
      expect(script).not.toContain('jq');
    }
  });
});

describe('typed lines while following', () => {
  const io = (out: string[], note: string[]): FollowIO => ({ write: (text) => void out.push(text), note: (text) => void note.push(text), style: makeStyle(false), interactive: true });

  it('y approves the waiting step once, n declines it, and other words go to the run as a message', async () => {
    const out: string[] = [];
    const note: string[] = [];
    const state = new FollowState();
    renderEvent({ type: 'tool.approval.required', payload: { tool: 'run_command', toolCallId: 'call-9', input: { command: 'rm -rf build' } } }, state, io(out, note), 'ab12cd3');
    const server = fakeServer({
      [`POST /api/code-space/tool-calls/call-9/approve`]: Response.json({ resumed: true }),
      [`POST /api/code-space/tool-calls/call-9/reject`]: Response.json({ resumed: true }),
      [`POST /api/code-space/runs/${RUN}/steer`]: Response.json({ message: { id: 'm1' } }),
    });
    const client = new RunClient({ baseUrl: 'http://127.0.0.1:3000', fetch: server.fetch, headers: () => ({}) });
    await handleTypedLine('y', state, client, RUN, io(out, note));
    expect(server.calls.find((call) => call.path.endsWith('/approve'))?.body).toEqual({ scope: 'once' });
    await handleTypedLine('hello there', state, client, RUN, io(out, note));
    expect(server.calls.find((call) => call.path.endsWith('/steer'))?.body).toEqual({ text: 'hello there', mode: 'queue' });
  });

  it('n declines a waiting step with a reason', async () => {
    const state = new FollowState();
    renderEvent({ type: 'tool.approval.required', payload: { tool: 'run_command', toolCallId: 'call-9', input: {} } }, state, io([], []), 'ab12cd3');
    const server = fakeServer({ [`POST /api/code-space/tool-calls/call-9/reject`]: Response.json({ resumed: true }) });
    const client = new RunClient({ baseUrl: 'http://127.0.0.1:3000', fetch: server.fetch, headers: () => ({}) });
    await handleTypedLine('n', state, client, RUN, io([], []));
    expect(server.calls.find((call) => call.path.endsWith('/reject'))?.body).toMatchObject({ reason: expect.stringContaining('declined') });
  });

  it('/stop asks first, and only y stops the run', async () => {
    const state = new FollowState();
    const server = fakeServer({ [`POST /api/code-space/runs/${RUN}/cancel`]: Response.json({ aborted: true }) });
    const client = new RunClient({ baseUrl: 'http://127.0.0.1:3000', fetch: server.fetch, headers: () => ({}) });
    const note: string[] = [];
    await handleTypedLine('/stop', state, client, RUN, io([], note));
    await handleTypedLine('no', state, client, RUN, io([], note));
    expect(server.calls.some((call) => call.path.endsWith('/cancel'))).toBe(false);
    await handleTypedLine('/stop', state, client, RUN, io([], note));
    await handleTypedLine('y', state, client, RUN, io([], note));
    expect(server.calls.some((call) => call.path.endsWith('/cancel'))).toBe(true);
  });

  it('a number answers the question asked, as its option label', async () => {
    const state = new FollowState();
    state.questions = [{ question: 'Which?', options: [{ label: 'Postgres' }, { label: 'SQLite' }] }];
    const server = fakeServer({ [`POST /api/code-space/runs/${RUN}/steer`]: Response.json({ message: { id: 'm1' } }) });
    const client = new RunClient({ baseUrl: 'http://127.0.0.1:3000', fetch: server.fetch, headers: () => ({}) });
    await handleTypedLine('2', state, client, RUN, io([], []));
    expect(server.calls.find((call) => call.path.endsWith('/steer'))?.body).toEqual({ text: 'SQLite', mode: 'queue' });
  });
});

describe('the terminal entry', () => {
  it('takes the connection options out of the arguments and refuses a remote address without --allow-remote', async () => {
    const { takeConnectionOptions, runTerminalCommand } = await import('../runTerminal');
    expect(takeConnectionOptions(['abc', '--base-url', 'http://127.0.0.1:4000/', '--yes'], {}, '/w')).toMatchObject({ rest: ['abc', '--yes'], baseUrl: 'http://127.0.0.1:4000' });
    const err: string[] = [];
    const code = await runTerminalCommand('runs', {
      argv: ['--base-url', 'https://example.com'],
      env: {},
      cwd: '/w',
      stdin: { isTTY: false } as NodeJS.ReadStream,
      stdout: { isTTY: false, write: () => true } as unknown as NodeJS.WriteStream,
      stderr: { write: (text: string) => void err.push(text) } as unknown as NodeJS.WriteStream,
      fetch: fakeServer({}).fetch,
      headers: () => ({}),
      readStdin: async () => '',
      continueConversation: async () => EXIT.ok,
    });
    expect(code).toBe(EXIT.usage);
    expect(err.join('')).toContain('not this machine');
  });

  it('prints completion for a shell, and refuses a missing shell', async () => {
    const { runTerminalCommand } = await import('../runTerminal');
    const out: string[] = [];
    const err: string[] = [];
    const env = (argv: string[]) => ({
      argv,
      env: {},
      cwd: '/w',
      stdin: { isTTY: false } as NodeJS.ReadStream,
      stdout: { isTTY: false, write: (text: string) => void out.push(text) } as unknown as NodeJS.WriteStream,
      stderr: { write: (text: string) => void err.push(text) } as unknown as NodeJS.WriteStream,
      fetch: fakeServer({}).fetch,
      headers: () => ({}),
      readStdin: async () => '',
      continueConversation: async () => EXIT.ok,
    });
    expect(await runTerminalCommand('completion', env(['fish']))).toBe(EXIT.ok);
    expect(out.join('')).toContain('complete -c codoptic');
    expect(await runTerminalCommand('completion', env([]))).toBe(EXIT.usage);
    expect(err.join('')).toContain('needs a shell');
  });
});

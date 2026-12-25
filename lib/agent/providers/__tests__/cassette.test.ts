import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CassetteReplayer,
  describeTurn,
  firstDifference,
  loadCassette,
  normaliseText,
  turnTransport,
  withCassette,
  type CassetteEntry,
} from '../cassette';
import { chatTurnWithToolsStream, setLiveTurnForTests, type ProviderSession } from '../index';
import type { ChatMessage, ChatWithToolsStreamEvent, ToolSpec } from '../types';

const NO_ENV = {} as NodeJS.ProcessEnv;
const TOOLS: ToolSpec[] = [{ name: 'read_file', description: 'Read a file.', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } }];
const SESSION: ProviderSession = { id: 'openai', model: 'test-model', apiKey: 'test-key' };

let dir: string;
const savedEnv = { record: process.env.CODOPTIC_RECORD_DIR, replay: process.env.CODOPTIC_REPLAY_FILE, secret: process.env.CASSETTE_DEMO_API_KEY };

beforeEach(async () => {
  dir = await mkdtemp(path.join(process.cwd(), '.tmp-cassette-unit-'));
  delete process.env.CODOPTIC_RECORD_DIR;
  delete process.env.CODOPTIC_REPLAY_FILE;
});

afterEach(async () => {
  setLiveTurnForTests(null);
  restore('CODOPTIC_RECORD_DIR', savedEnv.record);
  restore('CODOPTIC_REPLAY_FILE', savedEnv.replay);
  restore('CASSETTE_DEMO_API_KEY', savedEnv.secret);
  await rm(dir, { recursive: true, force: true });
});

function restore(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function user(content: string): ChatMessage {
  return { role: 'user', content };
}

/** A live transport that answers from a list and records how often it was called. */
function scriptedLive(events: ChatWithToolsStreamEvent[][]) {
  const queue = [...events];
  const state = { calls: 0 };
  setLiveTurnForTests(async function* () {
    state.calls += 1;
    const next = queue.shift();
    if (!next) throw new Error('no scripted turn left');
    for (const event of next) yield event;
  });
  return state;
}

function finalTurn(text: string): ChatWithToolsStreamEvent[] {
  return [
    { type: 'text_delta', delta: text },
    { type: 'final', turn: { text, toolCalls: [], stopReason: 'end_turn' } },
  ];
}

async function collect(generator: AsyncIterable<ChatWithToolsStreamEvent>): Promise<ChatWithToolsStreamEvent[]> {
  const out: ChatWithToolsStreamEvent[] = [];
  for await (const event of generator) out.push(event);
  return out;
}

describe('normaliseText', () => {
  it('replaces this checkout, temp paths, timestamps, ids and long numbers', () => {
    const text = `Edited ${process.cwd()}/src.ts at 2026-12-25T10:11:12.345Z (run 3f2504e0-4f89-41d3-9a73-56a4e7c1b2d0, took 1766657472000 ms) in /Users/someone/project/x.ts`;
    const out = normaliseText(text, NO_ENV);
    expect(out).toBe('Edited <path>/src.ts at <time> (run <uuid>, took <duration>) in <path>');
  });

  it('redacts a secret value before anything else', () => {
    expect(normaliseText('key is sk-demo-secret-123', ({ CASSETTE_DEMO_API_KEY: 'sk-demo-secret-123' }) as unknown as NodeJS.ProcessEnv)).not.toContain('sk-demo-secret-123');
  });
});

describe('describeTurn', () => {
  it('keeps the fingerprint when only ids, timestamps and absolute paths change', () => {
    const a = describeTurn({
      model: 'm',
      tools: TOOLS,
      messages: [
        user(`Look at ${process.cwd()}/a.ts on 2026-01-01T00:00:00Z`),
        { role: 'assistant', content: '', toolCalls: [{ id: 'call_1', name: 'read_file', input: { path: 'a.ts' } }] },
        { role: 'tool', content: '', toolResults: [{ toolCallId: 'call_1', content: 'ok' }] },
      ],
    }, NO_ENV);
    const b = describeTurn({
      model: 'm',
      tools: TOOLS,
      messages: [
        user(`Look at ${os.tmpdir()}/a.ts on 2027-02-02T11:11:11Z`),
        { role: 'assistant', content: '', toolCalls: [{ id: 'call_99', name: 'read_file', input: { path: 'a.ts' } }] },
        { role: 'tool', content: '', toolResults: [{ toolCallId: 'call_99', content: 'ok' }] },
      ],
    }, NO_ENV);
    expect(b.fingerprint).toBe(a.fingerprint);
  });

  it('changes the fingerprint when text, tool names or tool choice change', () => {
    const base = { model: 'm', tools: TOOLS, messages: [user('hello')] };
    const fp = describeTurn(base, NO_ENV).fingerprint;
    expect(describeTurn({ ...base, messages: [user('hello there')] }, NO_ENV).fingerprint).not.toBe(fp);
    expect(describeTurn({ ...base, tools: [{ ...TOOLS[0]!, name: 'open_file' }] }, NO_ENV).fingerprint).not.toBe(fp);
    expect(describeTurn({ ...base, toolChoice: 'required' }, NO_ENV).fingerprint).not.toBe(fp);
  });
});

describe('firstDifference', () => {
  it('names the message index and the text that differs', () => {
    const recorded = describeTurn({ model: 'm', tools: TOOLS, messages: [user('one'), user('two')] }, NO_ENV).shape;
    const now = describeTurn({ model: 'm', tools: TOOLS, messages: [user('one'), user('three')] }, NO_ENV).shape;
    expect(firstDifference(recorded, now)).toMatch(/messages\[1\] \(user\) text differs: recorded "two", now "three"/);
  });

  it('names a tool that was added and a message count that changed', () => {
    const recorded = describeTurn({ model: 'm', tools: TOOLS, messages: [user('one')] }, NO_ENV).shape;
    const withTool = describeTurn({ model: 'm', tools: [...TOOLS, { name: 'run_command', description: '', inputSchema: {} }], messages: [user('one')] }, NO_ENV).shape;
    const longer = describeTurn({ model: 'm', tools: TOOLS, messages: [user('one'), user('two')] }, NO_ENV).shape;
    expect(firstDifference(recorded, withTool)).toMatch(/tools: recorded \[read_file\], now \[read_file, run_command\]/);
    expect(firstDifference(recorded, longer)).toMatch(/message count: recorded 1, now 2/);
  });
});

describe('transport selection', () => {
  it('is live when no cassette variable is set and no scope is active', () => {
    expect(turnTransport(NO_ENV).kind).toBe('live');
  });

  it('refuses to record and replay at once', () => {
    expect(() => turnTransport({ CODOPTIC_RECORD_DIR: dir, CODOPTIC_REPLAY_FILE: path.join(dir, 'x.jsonl') } as unknown as NodeJS.ProcessEnv)).toThrow(/not both/);
  });

  it('with nothing set, a turn goes to the live transport and writes no file', async () => {
    const state = scriptedLive([finalTurn('hi')]);
    const events = await collect(chatTurnWithToolsStream(SESSION, [user('hi')], TOOLS));
    expect(state.calls).toBe(1);
    expect(events.map((event) => event.type)).toEqual(['text_delta', 'final']);
    await expect(stat(path.join(dir, 'cassette.jsonl'))).rejects.toThrow();
  });
});

describe('recording', () => {
  it('appends each turn with mode 0600 and redacts secrets before writing', async () => {
    process.env.CASSETTE_DEMO_API_KEY = 'sk-cassette-secret-9f8e7d';
    const file = path.join(dir, 'run.jsonl');
    scriptedLive([[{ type: 'text_delta', delta: 'leaks sk-cassette-secret-9f8e7d' }, { type: 'final', turn: { text: 'leaks sk-cassette-secret-9f8e7d', toolCalls: [], stopReason: 'end_turn' } }]]);

    await withCassette({ record: file }, () => collect(chatTurnWithToolsStream(SESSION, [user('one')], TOOLS)));

    const entries = loadCassette(file);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.seq).toBe(1);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, 'utf8')).not.toContain('sk-cassette-secret-9f8e7d');
  });

  it('records a provider error and replays it as the same error', async () => {
    const file = path.join(dir, 'error.jsonl');
    setLiveTurnForTests(async function* () {
      const err = Object.assign(new Error('rate limited upstream'), { name: 'RateLimitError', status: 429 });
      throw err;
    });
    await withCassette({ record: file }, async () => {
      await expect(collect(chatTurnWithToolsStream(SESSION, [user('one')], TOOLS))).rejects.toThrow('rate limited upstream');
    });
    setLiveTurnForTests(null);

    await withCassette({ replay: file }, async () => {
      const err = await collect(chatTurnWithToolsStream(SESSION, [user('one')], TOOLS)).catch((e: unknown) => e as Error & { status?: number });
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).name).toBe('RateLimitError');
      expect((err as { status?: number }).status).toBe(429);
    });
  });

  it('does not record a turn the user cancelled', async () => {
    const file = path.join(dir, 'abort.jsonl');
    setLiveTurnForTests(async function* () {
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    });
    await withCassette({ record: file }, async () => {
      await expect(collect(chatTurnWithToolsStream(SESSION, [user('one')], TOOLS))).rejects.toThrow('aborted');
    });
    await expect(stat(file)).rejects.toThrow();
  });
});

describe('replaying', () => {
  async function recordTwo(file: string) {
    scriptedLive([finalTurn('first answer'), finalTurn('second answer')]);
    await withCassette({ record: file }, async () => {
      await collect(chatTurnWithToolsStream(SESSION, [user('question A')], TOOLS));
      await collect(chatTurnWithToolsStream(SESSION, [user('question B')], TOOLS));
    });
    setLiveTurnForTests(null);
  }

  it('answers by fingerprint, so concurrent turns match whatever order they arrive in, without the network', async () => {
    const file = path.join(dir, 'two.jsonl');
    await recordTwo(file);
    const live = scriptedLive([]);

    await withCassette({ replay: file }, async () => {
      const b = await collect(chatTurnWithToolsStream(SESSION, [user('question B')], TOOLS));
      const a = await collect(chatTurnWithToolsStream(SESSION, [user('question A')], TOOLS));
      expect(JSON.stringify(b)).toContain('second answer');
      expect(JSON.stringify(a)).toContain('first answer');
    });
    expect(live.calls).toBe(0);
  });

  it('fails with the turn number and the first difference when a request changed', async () => {
    const file = path.join(dir, 'mismatch.jsonl');
    await recordTwo(file);
    const live = scriptedLive([]);

    await withCassette({ replay: file }, async () => {
      const attempt = collect(chatTurnWithToolsStream(SESSION, [user('question C')], TOOLS));
      await expect(attempt).rejects.toThrow(/Replay turn 1 \(mismatch\.jsonl\) does not match the request.*First difference: messages\[0\] \(user\) text differs/);
    });
    expect(live.calls).toBe(0);
  });

  it('matching by path accepts a reworded prompt, but not a run that did something else', async () => {
    const file = path.join(dir, 'path.jsonl');
    scriptedLive([finalTurn('one'), finalTurn('two')]);
    const did = (text: string): ChatMessage[] => [user('q'), { role: 'assistant', content: text }];
    await withCassette({ record: file }, async () => {
      await collect(chatTurnWithToolsStream(SESSION, [user('q')], TOOLS));
      await collect(chatTurnWithToolsStream(SESSION, did('first step'), TOOLS));
    });
    setLiveTurnForTests(null);
    await withCassette({ replay: file, match: 'path' }, async () => {
      await collect(chatTurnWithToolsStream(SESSION, [user('q, worded differently')], TOOLS));
      await expect(collect(chatTurnWithToolsStream(SESSION, did('another step'), TOOLS))).rejects.toThrow(/does not match/);
      await collect(chatTurnWithToolsStream(SESSION, did('first step'), TOOLS));
    });
  });

  it('fails when the run asks for more turns than were recorded', async () => {
    const file = path.join(dir, 'short.jsonl');
    scriptedLive([finalTurn('only one')]);
    await withCassette({ record: file }, () => collect(chatTurnWithToolsStream(SESSION, [user('q')], TOOLS)));
    setLiveTurnForTests(null);

    await withCassette({ replay: file }, async () => {
      await collect(chatTurnWithToolsStream(SESSION, [user('q')], TOOLS));
      await expect(collect(chatTurnWithToolsStream(SESSION, [user('q')], TOOLS))).rejects.toThrow(/Replay turn 2 .* all are used/);
    });
  });

  it('rejects a file that is not a cassette', async () => {
    const file = path.join(dir, 'bad.jsonl');
    await writeFile(file, '{"v":7}\n', 'utf8');
    expect(() => loadCassette(file)).toThrow(/line 1 is not a version 1 recorded turn/);
  });

  it('a replayer reports how many recorded turns remain', () => {
    const entry: CassetteEntry = { v: 1, seq: 1, fingerprint: 'abc', shape: { model: 'm', toolChoice: null, thinking: null, tools: [], messages: [] }, events: [] };
    const replayer = new CassetteReplayer('x.jsonl', [entry]);
    expect(replayer.unused()).toBe(1);
    replayer.take({ fingerprint: 'abc', path: 'p', shape: entry.shape });
    expect(replayer.unused()).toBe(0);
  });
});

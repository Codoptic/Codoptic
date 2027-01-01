import { mkdtemp, rm } from 'node:fs/promises';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeThroughWriters } from '../tools/editTools';

// The project's file list is read by a child process, which a pretend clock would stall. It is not what these tests check.
vi.mock('../buildList', () => ({ writerReference: async () => '' }));
import type { CodeAgentContext } from '../toolExecutor';

const MIN = 60_000;

interface Plan {
  /** When the writer ends, in milliseconds from the start. Undefined: the test ends it by hand with finish(). */
  at?: number;
  success?: boolean;
  summary?: string;
  turns?: number;
  /** Whether the writer leaves its file on disk. */
  writes?: boolean;
}

interface Result {
  role: string;
  summary: string;
  success: boolean;
  toolCalls: number;
  background?: boolean;
  helperId?: string;
}

let root: string;
let ids: number;
let spawns: Array<{ file: string; background: boolean; helperId?: string }>;
let ends: Map<string, { promise: Promise<Result>; resolve: (value: Result) => void }>;
let helperFile: Map<string, string>;
let delivered: string[];
let steerers: Array<() => void>;

const deferred = (file: string) => {
  let entry = ends.get(file);
  if (!entry) {
    let resolve: (value: Result) => void = () => undefined;
    const promise = new Promise<Result>((done) => (resolve = done));
    entry = { promise, resolve };
    ends.set(file, entry);
  }
  return entry;
};

/** The writer for `file` ends now: it leaves its file on disk when it wrote, and reports. */
function finish(file: string, plan: Plan = {}): void {
  const success = plan.success ?? true;
  if (success && plan.writes !== false) writeFileSync(path.join(root, file), `export const ${file.replace(/\W/g, '_')} = 1;\n`);
  deferred(file).resolve({ role: 'implementer', summary: plan.summary ?? `Wrote ${file}.`, success, toolCalls: plan.turns ?? 3 });
}

function plansOf(plans: Record<string, Plan>) {
  const started = new Set<string>();
  const start = (file: string) => {
    if (started.has(file)) return;
    started.add(file);
    const plan = plans[file] ?? {};
    if (plan.at !== undefined) setTimeout(() => finish(file, plan), plan.at);
  };
  return { start, planOf: (file: string) => plans[file] ?? {} };
}

function makeCtx(plans: Record<string, Plan>, options: { helpers: boolean; signal?: AbortController }) {
  const { start, planOf } = plansOf(plans);
  const helpers = {
    awaitHelper: async (id: string) => deferred(helperFile.get(id)!).promise,
    waitForSteer: (cancel: AbortSignal) =>
      new Promise<void>((resolve) => {
        steerers.push(resolve);
        cancel.addEventListener('abort', () => resolve(), { once: true });
      }),
    markDelivered: (id: string) => {
      delivered.push(id);
    },
    writerStatus: () => ({ minutes: 1, lastStep: 'edit_file' }),
  };
  const ctx = {
    root,
    userRequest: '',
    readFiles: new Set<string>(),
    signal: options.signal?.signal,
    spawnSubagent: async (request: { ownedFiles?: string[]; background?: boolean }) => {
      const file = request.ownedFiles![0]!;
      const background = Boolean(request.background);
      const helperId = background ? `h${++ids}` : undefined;
      spawns.push({ file, background, helperId });
      if (helperId) helperFile.set(helperId, file);
      start(file);
      if (!background) return deferred(file).promise;
      return { role: 'implementer', summary: `Started in the background as ${helperId}.`, success: true, toolCalls: 0, background: true, helperId } satisfies Result;
    },
    ...(options.helpers ? { helpers } : {}),
  };
  void planOf;
  return ctx as unknown as CodeAgentContext;
}

beforeEach(async () => {
  // Only the timers are faked: a file read between steps finishes on the real event loop.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  root = await mkdtemp(path.join(os.tmpdir(), 'wtw-'));
  mkdirSync(root, { recursive: true });
  ids = 0;
  spawns = [];
  ends = new Map();
  helperFile = new Map();
  delivered = [];
  steerers = [];
});

afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

/** Lets file reads and other real I/O finish, then moves the pretend clock on. */
async function tick(ms: number): Promise<void> {
  for (let step = 0; step < ms / 1000; step += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(1000);
  }
}

const files = (...names: string[]) => names.map((name) => ({ path: name, reason: `part ${name}` }));

describe('writers that finish in time give the same reply as before', () => {
  it('returns the same text whether the writers run in the foreground or in the background', async () => {
    const plans = { 'a.ts': { at: MIN }, 'b.ts': { at: 2 * MIN, turns: 5 } };
    const foreground = makeCtx(plans, { helpers: false });
    const runA = writeThroughWriters(files('a.ts', 'b.ts'), foreground);
    await tick(2 * MIN);
    const a = await runA;
    ends.clear();
    spawns = [];
    const background = makeCtx(plans, { helpers: true });
    const runB = writeThroughWriters(files('a.ts', 'b.ts'), background);
    await tick(2 * MIN);
    const b = await runB;
    expect(b.content).toEqual(a.content);
    expect(b.isError).toBe(false);
  });
});

describe('a slow writer does not hold the main agent', () => {
  it('returns at five minutes with the finished writers and names the one still working', async () => {
    const run = writeThroughWriters(files('a.ts', 's.ts'), makeCtx({ 'a.ts': { at: MIN }, 's.ts': {} }, { helpers: true }));
    let settled = false;
    void run.then(() => (settled = true));
    await tick(5 * MIN - 1000);
    expect(settled).toBe(false);
    await tick(1000);
    const reply = await run;
    expect(settled).toBe(true);
    expect(reply.content).toContain('- a.ts: written');
    expect(reply.content).toContain('s.ts: still being written by h2');
    expect(reply.content).toContain('Do not write it yourself');
    expect(reply.content).not.toContain('- s.ts: written');
    expect(delivered).toEqual(['h1']);
  });

  it('does not stop the writer, and its late report is not given twice', async () => {
    const run = writeThroughWriters(files('s.ts'), makeCtx({ 's.ts': {} }, { helpers: true }));
    await tick(5 * MIN);
    const reply = await run;
    expect(reply.content).toContain('still being written by h1');
    finish('s.ts', { summary: 'Done late.' });
    await tick(MIN);
    expect(delivered).toEqual([]);
    expect(spawns.map((spawn) => spawn.background)).toEqual([true]);
  });

  it('returns at once when the person sends a note during the wait', async () => {
    const run = writeThroughWriters(files('s.ts'), makeCtx({ 's.ts': {} }, { helpers: true }));
    await tick(2 * MIN);
    steerers.forEach((wake) => wake());
    const reply = await run;
    expect(reply.content).toContain('still being written by h1');
  });

  it('starts a file that waits for another only after that file is written, in the background', async () => {
    const run = writeThroughWriters([{ path: 'a.ts', reason: 'a' }, { path: 'b.ts', reason: 'b', uses: ['a.ts'] }], makeCtx({ 'a.ts': { at: 10 * MIN }, 'b.ts': { at: MIN } }, { helpers: true }));
    const reply = await (async () => {
      await tick(5 * MIN);
      return run;
    })();
    expect(spawns.map((spawn) => spawn.file)).toEqual(['a.ts']);
    expect(reply.content).toContain('b.ts: to come');
    await tick(6 * MIN);
    expect(spawns.map((spawn) => [spawn.file, spawn.background])).toEqual([['a.ts', true], ['b.ts', true]]);
  });

  it('starts nothing after the run is stopped', async () => {
    const stop = new AbortController();
    const run = writeThroughWriters([{ path: 'a.ts', reason: 'a' }, { path: 'b.ts', reason: 'b', uses: ['a.ts'] }], makeCtx({ 'a.ts': {} }, { helpers: true, signal: stop }));
    await tick(MIN);
    stop.abort();
    finish('a.ts', { success: false, summary: 'Stopped.', writes: false });
    await run;
    await tick(5 * MIN);
    expect(spawns.map((spawn) => spawn.file)).toEqual(['a.ts']);
  });

  it('keeps a writer that fails after the wait out of the reply, and does not throw', async () => {
    const run = writeThroughWriters(files('s.ts'), makeCtx({ 's.ts': { at: 7 * MIN, success: false, summary: 'The provider gave out.', writes: false } }, { helpers: true }));
    const reply = await (async () => {
      await tick(5 * MIN);
      return run;
    })();
    expect(reply.isError).toBe(false);
    await tick(3 * MIN);
    expect(delivered).toEqual([]);
  });
});

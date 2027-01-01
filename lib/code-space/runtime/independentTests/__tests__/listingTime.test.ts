import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ChatMessage, type ToolSpec } from '@/lib/agent/providers';
import { checkVerdict, independentRound, independentSummary } from '../round';
import { testIndependently } from '../tester';

// The listing of what a request demands: what runs side by side, how long it may take, and what the check reports about its time.

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);
// Captured before any fake clock is installed: real time is what file reads wait on.
const realTimeout = globalThis.setTimeout;
const realSleep = (ms: number) => new Promise<void>((done) => realTimeout(done, ms));
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const call = (name: string, input: Record<string, unknown>) => turn({ toolCalls: [{ id: name, name, input }] });

const terminal = {
  run: async (command: { command: string; args: string[]; cwd: string }) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const ran = spawnSync(command.command, command.args, { cwd: command.cwd, encoding: 'utf8', env });
    return { status: ran.status === 0 ? 'passed' : 'failed', output: `${ran.stdout}${ran.stderr}` };
  },
} as never;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-listing-'));
  await mkdir(path.join(root, 'tests'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
  await writeFile(path.join(root, 'double.mjs'), 'export function double(x) {\n  return x * 2;\n}\n');
  await writeFile(path.join(root, 'SPEC.md'), '# double\n\nDouble returns twice the number: double(x) is x * 2.\n');
  mocked.mockReset();
});
afterEach(async () => {
  vi.useRealTimers();
  await rm(root, { recursive: true, force: true });
});

const REQUEST = 'Double a number. Follow SPEC.md.';
const input = (extra = {}) => ({ session: { id: 'openai', model: 'm', apiKey: '' } as never, root, request: REQUEST, changed: ['double.mjs'], written: new Set(['double.mjs']), projectFiles: ['package.json', 'double.mjs', 'SPEC.md'], terminal, ...extra });

/** What a call is, for the counts: a part of a document is told apart from the whole-request list. */
const kindOf = (tool: string, content: string) => (tool === 'points_to_check' ? (content.includes('The part:') ? 'part' : 'points') : tool);

/** How each model call behaves: answered after some ms, never ('hang'), or at once. `nth` counts calls of the same kind from 1. */
type Plan = (kind: string, nth: number) => number | 'hang';
let plan: Plan = () => 0;
const active = new Map<string, number>();
const together = new Set<string>();
const requests: string[] = [];

function scripted() {
  const seen = new Map<string, number>();
  mocked.mockImplementation(async (...args: unknown[]) => {
    const tools = args[2] as ToolSpec[];
    const messages = args[1] as ChatMessage[];
    const options = args[3] as { signal?: AbortSignal };
    const tool = tools[0]?.name ?? 'write';
    const content = messages.map((message) => message.content).join('\n');
    const kind = kindOf(tool, content);
    const nth = (seen.get(kind) ?? 0) + 1;
    seen.set(kind, nth);
    requests.push(kind);
    // Every other kind in flight at this moment: the pairs that run side by side.
    for (const [other, count] of active) if (count > 0) together.add([kind, other].sort().join('+'));
    active.set(kind, (active.get(kind) ?? 0) + 1);
    try {
      const wait = plan(kind, nth);
      if (wait === 'hang') await new Promise((_, reject) => options.signal?.addEventListener('abort', () => reject(new Error('aborted'))));
      else if (wait) await new Promise<void>((done) => globalThis.setTimeout(done, wait));
      return reply(tool, content);
    } finally {
      active.set(kind, (active.get(kind) ?? 1) - 1);
    }
  });
}

function reply(tool: string, content: string): AssistantTurn {
  if (tool === 'where_demands_are') return call(tool, { in_comments: false, words: '' });
  if (tool === 'documents_to_follow') return call(tool, { documents: ['SPEC.md'], words: 'Follow SPEC.md' });
  if (tool === 'points_to_check') {
    return call(tool, { points: [{ asked: content.includes('The part:') ? 'Double returns twice the number' : 'Double a number', requirement: 'It doubles a number.', example: '4', expected: '8' }] });
  }
  if (tool === 'write') return turn({ text: "```js\nimport { show } from './codoptic-show.mjs';\nimport { it } from 'node:test';\nimport { double } from '../double.mjs';\nit('probe', async () => { await show(() => ({ result: double(4) })); });\n```", stopReason: 'end_turn' });
  const good = /"result": 8/.test(content);
  return call(tool, { correct: '8', correct_kind: 'number', found: '', verdict: good ? 'right' : 'wrong', wrong_part: '', missing_part: '', why: '', taken_back: false, working: '', input_valid: true, evidence_exact: true, claim_holds: !good });
}

beforeEach(() => {
  plan = () => 0;
  active.clear();
  together.clear();
  requests.length = 0;
});

/** Long enough for two calls that start together to be seen together on a busy computer; one after the other they never are. */
const OVERLAP_MS = 600;

describe('the listing runs side by side where it can', () => {
  it('asks which documents to follow and what the request asks for at the same time', async () => {
    scripted();
    plan = (kind) => (kind === 'where_demands_are' || kind === 'documents_to_follow' ? OVERLAP_MS : 0);
    expect(await testIndependently(input())).toMatchObject({ status: 'passed', held: ['P1'], faults: [] });
    expect(together.has('documents_to_follow+where_demands_are')).toBe(true);
  }, 30_000);

  it('lists the whole request and the parts of the documents at the same time', async () => {
    scripted();
    plan = (kind) => (kind === 'points' || kind === 'part' ? OVERLAP_MS : 0);
    expect(await testIndependently(input())).toMatchObject({ status: 'passed', held: ['P1'], faults: [] });
    expect(together.has('part+points')).toBe(true);
    expect(requests.filter((kind) => kind === 'part').length).toBeGreaterThanOrEqual(1);
  }, 30_000);
});

describe('a check with nothing it can call', () => {
  // Not an early end: a changed script with no exports is still probed, since a probe can run a program the request names (commandLine.test.ts).
  it('still lists and probes a change that exposes no public names, and ends unsettled rather than passed', async () => {
    await writeFile(path.join(root, 'double.mjs'), 'const x = 1;\nfunction helper() { return x; }\n');
    scripted();
    const result = await testIndependently(input({ request: 'Double a number.', projectFiles: ['package.json', 'double.mjs'] }));
    expect(result).toMatchObject({ status: 'unavailable', faults: [] });
    expect(requests).toContain('points');
  });
});

describe('the listing has a time limit', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));

  /** Moves the fake clock until the work ends or the limit is passed. Real time is given to file reads between steps. */
  async function drive<T>(work: Promise<T>, limitMs: number): Promise<T> {
    let settled = false;
    void work.then(() => void (settled = true), () => void (settled = true));
    for (let at = 0; at < limitMs && !settled; at += 1_000) {
      await vi.advanceTimersByTimeAsync(1_000);
      await realSleep(3);
      // A file still being read takes no fake time: on a busy computer it took a second or two of it, and the limit looked missed.
      // Quiet several times in a row, since one read often follows another.
      for (let quiet = 0; quiet < 5 && !settled; quiet += 1) {
        if (process.getActiveResourcesInfo().some((name) => /^(FSReq|Process)/.test(name))) quiet = -1;
        await realSleep(1);
      }
    }
    return work;
  }

  it('a slow listing call is asked again after 40 s, and the answer that comes first is used', async () => {
    scripted();
    plan = (kind, nth) => (kind === 'points' && nth === 1 ? 50_000 : 0);
    const result = await drive(testIndependently(input()), 300_000);
    expect(result).toMatchObject({ status: 'passed', held: ['P1'], faults: [], open: [] });
    expect(result.cut).toBeUndefined();
    expect(requests.filter((kind) => kind === 'points').length).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('a listing that never answers is cut at 4 minutes and ends as unavailable, never passed', async () => {
    scripted();
    plan = (kind) => (kind === 'where_demands_are' ? 'hang' : 0);
    const started = Date.now();
    const result = await drive(testIndependently(input()), 600_000);
    expect(result).toMatchObject({ status: 'unavailable', faults: [], cut: true });
    expect(result.note).toMatch(/cut short/);
    expect(Date.now() - started).toBeLessThanOrEqual(240_000 + 1_000);
    // Once the listing is cut, nothing is probed and nothing is read.
    expect(requests.filter((kind) => kind === 'write' || kind === 'read_result')).toHaveLength(0);
  }, 60_000);

  it('a listing where every answer is slow but in time gives the same result as a quick one', async () => {
    scripted();
    plan = (kind) => (kind === 'where_demands_are' || kind === 'documents_to_follow' || kind === 'points' || kind === 'part' ? 30_000 : 0);
    const result = await drive(testIndependently(input()), 600_000);
    expect(result).toMatchObject({ status: 'passed', held: ['P1'], faults: [], open: [] });
    expect(result.cut).toBeUndefined();
  }, 60_000);

  it('counts a document part that hangs as one point left open: one held against one unread does not pass, and it is named', async () => {
    scripted();
    plan = (kind) => (kind === 'part' ? 'hang' : 0);
    const result = await drive(testIndependently(input()), 600_000);
    expect(result).toMatchObject({ status: 'unavailable', unread: 1, held: ['P1'], faults: [] });
    expect(result.cut).toBeUndefined();
    expect(result.note).toMatch(/cut short/);
    // The next round goes on from the same points: a slow provider does not cost another four minutes of listing each time.
    requests.length = 0;
    const next = await drive(testIndependently(input({ previous: result })), 600_000);
    expect(next).toMatchObject({ status: 'unavailable', unread: 1 });
    expect(requests).not.toContain('points');
    expect(requests).not.toContain('part');
  }, 60_000);

  it('passes when most is settled, and says which part was not read', async () => {
    scripted();
    const two = [1, 2].map((n) => ({ asked: 'Double a number', requirement: `It doubles a number, case ${n}.`, example: String(n), expected: String(2 * n) }));
    const answer = mocked.getMockImplementation()!;
    mocked.mockImplementation(async (...args) => {
      const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
      const out = await answer(...args);
      return (args[2] as ToolSpec[])[0]?.name === 'points_to_check' && !content.includes('The part:') ? call('points_to_check', { points: two }) : out;
    });
    plan = (kind) => (kind === 'part' ? 'hang' : 0);
    const result = await drive(testIndependently(input()), 600_000);
    expect(result).toMatchObject({ status: 'passed', unread: 1, held: ['P1', 'P2'] });
    expect(checkVerdict({ result, mark: '', rounds: 1 }, 0)).toEqual({ kind: 'held', open: ['1 part of the document it follows was not read in time'] });
    expect(independentSummary(result)).toBe('Independent check: 2 of 2 points hold, 1 part of the document it follows was not read in time');
  }, 60_000);

  it('does not rest on a list made early that was cut short: it is asked again', async () => {
    scripted();
    const prepared = async () => ({ names: 'double', follow: false, interfaces: '', calls: '', own: null, madeUp: false, points: [], followed: [], drafts: new Map(), cut: true });
    expect(await drive(testIndependently(input({ prepared })), 300_000)).toMatchObject({ status: 'passed', held: ['P1'] });
  }, 60_000);
});

describe('the check reports how its time went', () => {
  it('puts the time, the calls and the longest call of each phase in review.completed, with no words of the request', async () => {
    scripted();
    const emitRuntime = vi.fn<(type: string, payload: unknown) => Promise<void>>(async () => undefined);
    const ctx = {
      root,
      ledger: new Map([['double.mjs', { beforeContent: '', afterContent: 'export function double(x) {\n  return x * 2;\n}\n', existedBefore: false, deleted: false }]]),
      emit: vi.fn(),
      emitRuntime,
      runId: 'run-1',
      autonomy: 'auto',
      personSaid: [],
      independent: undefined,
      agreedPoints: undefined,
      checkAhead: undefined,
    } as never;
    // The round's own clock is passed on to the check: the same terminal as the other tests, since probes refuse to run under the test runner.
    await independentRound(ctx, { session: { id: 'openai', model: 'm', apiKey: '' } as never, prompt: REQUEST, test: (checkInput) => testIndependently({ ...checkInput, terminal }) });
    const completed = emitRuntime.mock.calls.find(([type]) => type === 'review.completed')?.[1] as Record<string, unknown>;
    expect(completed).toBeDefined();
    const timing = completed.timing as Record<'listing' | 'probing' | 'reading', { ms: number; calls: number; longest: number }>;
    expect(timing.listing.calls).toBeGreaterThanOrEqual(2);
    expect(timing.probing.calls).toBeGreaterThanOrEqual(1);
    expect(timing.reading.calls).toBeGreaterThanOrEqual(1);
    expect(timing.listing.longest).toBeLessThanOrEqual(timing.listing.ms + 1);
    expect(JSON.stringify(completed)).not.toMatch(/Double a number|SPEC|Follow/);
  }, 60_000);
});

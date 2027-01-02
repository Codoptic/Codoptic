/** A complaint that says itself that the test was wrong is not held against the code (long run of 2 January 2027). */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ChatMessage, type ToolSpec } from '@/lib/agent/providers';
import { testIndependently, type IndependentResult } from '../tester';

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const call = (name: string, input: Record<string, unknown>) => turn({ toolCalls: [{ id: name, name, input }] });

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-complaint-'));
  mocked.mockReset();
  await writeFile(path.join(root, 'stock.mjs'), 'export function take(item, n) { item.q -= n; return item; }\n');
});
afterEach(() => rm(root, { recursive: true, force: true }));

const terminal = {
  run: async (command: { command: string; args: string[]; cwd: string }) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const ran = spawnSync(command.command, command.args, { cwd: command.cwd, encoding: 'utf8', env });
    return { status: ran.status === 0 ? 'passed' : 'failed', output: `${ran.stdout}${ran.stderr}` };
  },
} as never;

const WHY = 'The code lowers q correctly. The point needs an item that is sold out, which this test does not provide.';

/** One round, with what each of the two readers says the complaint blames. */
async function round(says: string[], previous?: IndependentResult) {
  const asked: string[] = [];
  let at = 0;
  mocked.mockImplementation(async (...args: unknown[]) => {
    const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
    const tool = (args[2] as ToolSpec[])[0]?.name ?? 'write';
    if (tool === 'points_to_check') return call(tool, { points: [{ asked: 'refuses to go below zero', requirement: 'Taking too much leaves q as it was.', example: '2 and 3', expected: '2' }] });
    if (tool === 'where_demands_are') return call(tool, { in_comments: false, words: '' });
    if (tool === 'write') return turn({ text: "```js\nimport { show } from './codoptic-show.mjs';\nimport { it } from 'node:test';\nimport { take } from '../stock.mjs';\nit('probe', async () => { await show(() => take({ q: 2 }, 3)); });\n```", stopReason: 'end_turn' });
    if (tool === 'read_result') return call(tool, { correct: '2', correct_kind: 'other', found: '', verdict: 'wrong', wrong_part: '"q": -1', missing_part: 'q of 2', why: WHY });
    if (tool === 'what_it_says') {
      asked.push(content);
      return call(tool, { words: 'which this test does not provide', says: says[at++ % says.length] });
    }
    return call(tool, { words: '', left_open: false, about: '', asked: false, working: '', input_valid: true, evidence_exact: true, claim_holds: true, why: '' });
  });
  const result = await testIndependently({ session: { id: 'openai', model: 'test', apiKey: '' }, root, request: 'Write stock.mjs with take(item, n), which lowers item.q and refuses to go below zero.', changed: ['stock.mjs'], written: new Set(['stock.mjs']), projectFiles: ['stock.mjs'], terminal, ...(previous ? { previous } : {}) } as never);
  return { result, asked };
}

describe('a complaint that blames its own test', () => {
  it('leaves the point open, with a new probe next time', async () => {
    const { result, asked } = await round(['blames_test']);
    expect(asked[0]).toContain(WHY);
    expect(result.faults).toEqual([]);
    expect(result.open).toEqual(['P1']);
    expect(result.probes.P1).toBeUndefined();
  }, 40_000);

  it('is still a fault when the two answers differ, or both blame the code', async () => {
    expect((await round(['blames_test', 'blames_code'])).result.faults).toHaveLength(1);
    expect((await round(['blames_code'])).result.faults).toHaveLength(1);
  }, 40_000);

  it('is dropped in a later round too, when the same result comes back', async () => {
    const first = (await round(['blames_code'])).result;
    expect(first.faults).toHaveLength(1);
    const { result } = await round(['blames_test'], first);
    expect(result.faults).toEqual([]);
    expect(result.held).toEqual([]);
  }, 40_000);
});

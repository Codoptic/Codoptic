/** A point that one look does not settle gets one more, which shows the values, and two things never prove a fault by themselves. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ChatMessage, type ToolSpec } from '@/lib/agent/providers';
import { provesNothingYet, testIndependently } from '../tester';

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const call = (name: string, input: Record<string, unknown>) => turn({ toolCalls: [{ id: name, name, input }] });

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-clearer-'));
  mocked.mockReset();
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

const REQUEST = 'Write stock.mjs with take(item, n), which lowers item.q and refuses to go below zero.';

/** The model: writes the plain probe first and the clearer one when asked again, and reads each output with `read`. */
async function check(code: string, plain: string, clearer: string, read: (shown: string) => 'right' | 'wrong' | 'cannot_tell') {
  await writeFile(path.join(root, 'stock.mjs'), code);
  const file = (body: string) => turn({ text: `\`\`\`js\nimport { show } from './codoptic-show.mjs';\nimport { it } from 'node:test';\nimport { take } from '../stock.mjs';\nit('probe', async () => { ${body} });\n\`\`\``, stopReason: 'end_turn' });
  const asked: string[] = [];
  mocked.mockImplementation(async (...args: unknown[]) => {
    const messages = args[1] as ChatMessage[];
    const content = messages.map((message) => message.content).join('\n');
    const tool = (args[2] as ToolSpec[])[0]?.name ?? 'write';
    if (tool === 'points_to_check') return call(tool, { points: [{ asked: 'refuses to go below zero', requirement: 'Taking too much leaves q as it was.', example: '2 and 3', expected: '2' }] });
    if (tool === 'where_demands_are') return call(tool, { in_comments: false, words: '' });
    if (tool === 'write') {
      const again = /could not tell from that whether the point holds/.test(content);
      if (again) asked.push(String(messages[messages.length - 1]!.content));
      return file(again ? clearer : plain);
    }
    if (tool === 'read_result') {
      const shown = content.slice(content.lastIndexOf('gave'));
      const verdict = read(content);
      return call(tool, { correct: '2', correct_kind: 'other', found: '', verdict, wrong_part: /"q": \d+/.exec(shown)?.[0] ?? '', missing_part: verdict === 'wrong' ? 'q of 2' : '', why: 'It should be 2.' });
    }
    return call(tool, { words: '', left_open: false, about: '', asked: false, working: '', input_valid: true, evidence_exact: true, claim_holds: true, why: '' });
  });
  const result = await testIndependently({ session: { id: 'openai', model: 'test', apiKey: '' }, root, request: REQUEST, changed: ['stock.mjs'], written: new Set(['stock.mjs']), projectFiles: ['stock.mjs'], terminal } as never);
  return { result, asked };
}

const PLAIN = 'await show(() => take({ q: 2 }, 3));';
const CLEARER = 'await show(() => { const item = { q: 2 }; let error = null; try { take(item, 3); } catch (e) { error = e.message; } return { error, q: item.q }; });';

describe('a second, clearer look', () => {
  it('shows what the values are after a refusal by an error, which is then no fault', async () => {
    const { result, asked } = await check("export function take(item, n) { if (n > item.q) throw new Error('not enough'); item.q -= n; }\n", PLAIN, CLEARER, (content) => (/"q": 2/.test(content) ? 'right' : 'wrong'));
    expect(result.faults).toEqual([]);
    expect(result.held).toEqual(['P1']);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('The error is a refusal');
  }, 40_000);

  it('still finds the fault when the item was changed before the error', async () => {
    const { result } = await check("export function take(item, n) { item.q -= n; if (item.q < 0) throw new Error('not enough'); }\n", PLAIN, CLEARER, (content) => (/"q": 2/.test(content) ? 'right' : 'wrong'));
    expect(result.faults).toHaveLength(1);
    expect(result.faults[0]!.shown).toContain('"q": -1');
  }, 40_000);

  it('is asked for once when the reader cannot tell, and the point stays open when that does not help', async () => {
    const { result, asked } = await check('export function take(item, n) { item.q = Math.max(0, item.q - n); return item; }\n', PLAIN, CLEARER, () => 'cannot_tell');
    expect(asked).toHaveLength(1);
    expect(result.faults).toEqual([]);
    expect(result.open).toEqual(['P1']);
  }, 40_000);
});

describe('what proves nothing yet', () => {
  it.each([
    ['It threw an error: Error: not enough stock', 'refuses to go below zero', true],
    ['It threw an error: StockError: no', 'Stock must never go below zero.', true],
    ['It threw an error: TypeError: x is not a function', 'refuses to go below zero', false],
    ['It threw an error: Error: boom', 'adds two numbers', false],
    ['"undefined"', 'add or remove stock', true],
    ['"undefined"', 'returns the new quantity', false],
    ['{"q": 1}', 'refuses to go below zero', false],
  ])('%s, asked "%s": %s', (shown, request, nothing) => {
    expect(provesNothingYet(shown, request) !== null).toBe(nothing);
  });
});

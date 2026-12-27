// @vitest-environment node
// Real browser, real dev server; only the model is played.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BrowserController } from '../browserController';
import { brokenForAgent, plainPicture, useFeature } from '../screenCheck/useFeature';
import { triedNote } from '../run/helperNotes';
import { TerminalRunner } from '../terminalRunner';

const chat = vi.hoisted(() => vi.fn());
vi.mock('@/lib/agent/providers', async (original) => ({ ...(await original<object>()), chatTurnWithTools: chat }));

let work: string;
let state: string;
const before = process.env.CODOPTIC_STATE_DIR;
beforeAll(async () => {
  work = await fs.mkdtemp(path.join(os.tmpdir(), 'use-site-'));
  state = await fs.mkdtemp(path.join(os.tmpdir(), 'use-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  await fs.cp(fileURLToPath(new URL('../__fixtures__/useSite', import.meta.url)), work, { recursive: true });
});
afterAll(async () => {
  if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = before;
  await fs.rm(work, { recursive: true, force: true });
  await fs.rm(state, { recursive: true, force: true });
});
beforeEach(() => chat.mockReset());

type Call = { name: string; input: Record<string, unknown> };
const seen: string[] = [];
/** Plays the model: the list first, then for each thing its own replies in turn; whoever weighs a claim says `holds`. */
function play(replies: Record<string, Call[][]>, holds = true) {
  seen.length = 0;
  const queues = Object.fromEntries(Object.entries(replies).map(([thing, list]) => [thing, [...list]]));
  chat.mockImplementation(async (_session: unknown, messages: Array<{ role: string; content: string; toolResults?: Array<{ content: string }> }>, tools: Array<{ name: string }> = []) => {
    const turn = (calls: Call[]) => ({ text: '', stopReason: 'tool_use', toolCalls: calls.map((call, index) => ({ id: `c${index}`, ...call })) });
    const names = tools.map((tool) => tool.name);
    if (names.includes('things_to_try')) return turn([{ name: 'things_to_try', input: { things: Object.keys(replies).map((asked) => ({ asked, does: asked })) } }]);
    if (names.includes('weigh_claim')) return turn([{ name: 'weigh_claim', input: { working: '', claim_holds: holds } }]);
    if (!tools.length) return { text: 'The page is white and every word can be read.', stopReason: 'end_turn', toolCalls: [] };
    for (const result of messages.at(-1)?.toolResults ?? []) seen.push(result.content);
    const thing = Object.keys(replies).find((name) => messages[1]!.content.includes(`The thing to do:\n${name}`))!;
    return turn(queues[thing]!.shift() ?? [report('not_tried')]);
  });
}
const report = (verdict: string, more: Record<string, unknown> = {}): Call => ({ name: 'report', input: { steps: 's', seen: 'x', verdict, wrong_part: '', missing_part: '', ...more } });
const go = () => useFeature({ session: { id: 'openai', model: 'm', apiKey: '' } as never, root: work, runId: 'run:use', request: 'Let me upload a background and paint it blue', changedPaths: ['index.html'], browser: new BrowserController(), terminal: new TerminalRunner() });
const step = (input: Record<string, unknown>): Call => ({ name: 'do_in_page', input });

it('presses the named button to give a file, and says what works and what does not', async () => {
  play({
    'Upload a background.': [
      [step({ do: 'click', role: 'button', name: 'Upload background' })],
      [step({ do: 'choose_file', role: 'button', name: 'Upload background', file: 'light picture' })],
      [step({ do: 'choose_file', role: 'button', name: 'Upload background', file: 'dark picture' }), { name: 'look', input: { question: 'What colour is the page?' } }],
      [report('works')],
    ],
  });
  expect((await go())?.tried).toMatchObject([{ asked: 'Upload a background.', verdict: 'works' }]);
  expect(seen[0]).toContain('asking for a file');
  expect(seen[1]).toContain('Background is light.png');
  expect(seen[2]).toContain('Background is dark.png');
  expect(seen[3]).toContain('white');
}, 60_000);

it('tries each thing in a browser of its own', async () => {
  play({
    'Paint it blue.': [[step({ do: 'click', role: 'button', name: 'Paint it blue' })], [report('broken', { wrong_part: 'Nothing happened' })]],
    'Upload a background.': [[step({ do: 'press', text: 'Escape' })], [report('broken', { wrong_part: 'Nothing chosen' })]],
  });
  const result = await go();
  expect(result?.tried.map((item) => [item.asked, item.verdict])).toEqual([['Paint it blue.', 'broken'], ['Upload a background.', 'broken']]);
  expect(brokenForAgent(result!)).toContain('Paint it blue.');
}, 60_000);

it('takes no claim, good or bad, that the record does not show', async () => {
  const unproven = [report('broken', { wrong_part: 'words that are nowhere' })];
  play({ 'Upload a background.': [unproven, unproven, unproven, unproven] });
  expect((await go())?.tried.map((item) => item.verdict)).toEqual(['not_tried']);
  expect(seen[0]).toContain('does not show that it is broken');
  const claim = [report('works')];
  play({ 'Upload a background.': [claim, claim, claim, claim] }, false);
  expect((await go())?.tried.map((item) => item.verdict)).toEqual(['not_tried']);
  expect(seen[0]).toContain('does not show it yet');
}, 90_000);

it('leaves out advice the request does not ask for, so it is never tried or reported', async () => {
  play({
    'Upload a background.': [[report('works')]],
    'Enter an unusual input.': [[report('broken', { wrong_part: 'anything' })]],
  });
  const result = await go();
  expect(result?.tried.map((item) => item.asked)).toEqual(['Upload a background.']);
  expect(triedNote(undefined, result)).toBe('In a browser, 1 of 1 things asked for work.');
}, 60_000);

it('sends nothing to another site', async () => {
  play({ 'Upload a background.': [[step({ do: 'click', role: 'button', name: 'Send to another site' })], [report('works')]] });
  await go();
  expect(seen[0]).toContain('Not sent');
}, 60_000);

it('makes pictures a browser can read', () => {
  expect(plainPicture(25).subarray(1, 4).toString()).toBe('PNG');
});

it('tells the person what was tried and what was not', () => {
  const called = { status: 'unavailable', points: [{ id: 'P1', requirement: 'a' }, { id: 'P2', requirement: 'b' }], held: ['P1'], open: ['P2'] };
  expect(triedNote(called, null)).toBe('Checking the code against your request settled 1 of 2 points; the rest were not checked.');
  expect(triedNote(undefined, { status: 'done', tried: [{ asked: 'Upload a background.', verdict: 'works' }, { asked: 'Paint it blue.', verdict: 'not_tried' }] })).toBe('In a browser, 1 of 2 things asked for work.\nNot settled in the browser: Paint it blue.');
  const many = ['A.', 'B.', 'C.', 'D.', 'E.'].map((asked) => ({ asked: `Thing ${asked}`, verdict: 'broken' }));
  expect(triedNote(undefined, { status: 'done', tried: many })).toBe('In a browser, 0 of 5 things asked for work.\nDid not work in the browser: Thing A; Thing B; Thing C; and 2 more.');
  expect(triedNote(undefined, null)).toBe('');
});

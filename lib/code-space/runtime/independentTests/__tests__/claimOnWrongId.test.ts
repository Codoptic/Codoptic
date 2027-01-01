import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ChatMessage, type ToolSpec } from '@/lib/agent/providers';
import { passedAnId, proven, testIndependently } from '../tester';

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);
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
  root = await mkdtemp(path.join(process.cwd(), '.tmp-claim-'));
  await writeFile(path.join(root, 'package.json'), JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }));
  await mkdir(path.join(root, 'test'));
  await writeFile(path.join(root, 'test/a.test.js'), "import { test } from 'node:test';\ntest('loads', () => {});\n");
  mocked.mockReset();
});
afterEach(() => rm(root, { recursive: true, force: true }));

// Ids start at 1 and sit in a field of their own.
const store = (complete: string) => `const items = [];\nexport function add(text) { const item = { key: items.length + 1, text, done: false }; items.push(item); return item; }\nexport function complete(key) { const item = items.find((one) => one.key === key); if (item) ${complete}; }\nexport const list = () => items;\nexport const countOpen = () => items.filter((item) => !item.done).length;\n`;
const file = (body: string) => `import { show } from './codoptic-show.mjs';\nimport { it } from 'node:test';\nimport { add, complete, list, countOpen } from '../store.js';\nit('probe', async () => { ${body} });\n`;
const GUESSED = file("add('a'); add('b'); complete(0); await show(() => countOpen());");
const LOOK = file("const made = add('a'); add('b'); await show(() => ({ made, listed: list() }));");
const again = (field: string) => file(`const made = add('a'); add('b'); complete(made.${field}); const result = countOpen(); await show(() => ({ passed: made.${field}, result }));`);

/** A model that guesses the id, and reads what it is shown truly. */
const script = (rewritten: string[], options: { known?: boolean; takenBack?: boolean } = {}) => {
  const asked: string[] = [];
  mocked.mockImplementation(async (...args: unknown[]) => {
    const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
    const tool = (args[2] as ToolSpec[])[0]?.name ?? 'write';
    asked.push(tool);
    if (tool === 'write') return turn({ text: content.includes('This is what the code really gives back') ? rewritten.shift() ?? '' : content.includes('shows one object: made') ? LOOK : GUESSED, stopReason: 'end_turn' });
    if (tool === 'points_at_thing') return call(tool, { written: '0', form_known: options.known ?? false });
    if (tool === 'complaint_rests_on') return call(tool, { words: '', left_open: false });
    if (tool !== 'read_result') return call(tool, { in_comments: false, words: '', asked: true });
    const shown = content.split('What the code gave back:\n')[1]!.trim();
    const open = /^\d$/.test(shown) ? shown : /"result": (\d)/.exec(shown)?.[1];
    return call(tool, { correct: '1', correct_kind: 'number', found: open, verdict: open === '1' ? 'right' : 'wrong', wrong_part: open === '1' ? '' : /^\d$/.test(shown) ? shown : `"result": ${open}`, missing_part: '', why: 'One of two was completed, so one is open.', taken_back: options.takenBack ?? false });
  });
  return asked;
};
const check = async (source: string) => {
  await writeFile(path.join(root, 'store.js'), source);
  return testIndependently({
    session: { id: 'openai', model: 'm', apiKey: '' }, root, terminal, request: 'Write store.js: add, complete, and countOpen, which counts open items.', changed: ['store.js'], written: new Set(['store.js']), projectFiles: ['package.json', 'store.js', 'test/a.test.js'],
    points: [{ id: 'P1', requirement: 'countOpen counts only open items', example: 'two items, one completed', expected: '1', asked: 'counts open items' }],
  });
};

describe('a complaint that rests on an id the check made up', () => {
  it('is settled with the id the code really gives, and right code is left alone', async () => {
    script([again('key')]);
    expect(await check(store('item.done = true'))).toMatchObject({ status: 'passed', held: ['P1'], faults: [] });
  }, 30_000);

  it('still stands when the code is at fault', async () => {
    script([again('key')]);
    expect(await check(store('item.finished = true'))).toMatchObject({ status: 'failed', faults: [{ point: { id: 'P1' } }] });
  }, 30_000);

  it('is dropped when no probe passes a real id, after one correction', async () => {
    // The field is called key: made.id is undefined.
    script([again('id'), again('id')]);
    expect(await check(store('item.done = true'))).toMatchObject({ status: 'unavailable', faults: [], open: ['P1'] });
    script([again('id'), again('key')]);
    expect((await check(store('item.done = true'))).held).toEqual(['P1']);
  }, 30_000);

  it('needs no second look when what is passed is known to be right', async () => {
    const asked = script([], { known: true });
    expect((await check(store('item.finished = true'))).status).toBe('failed');
    expect(asked.filter((tool) => tool === 'write')).toHaveLength(1);
  }, 30_000);

  it('does not stand when its reader took it back', async () => {
    script([again('key')], { takenBack: true });
    expect((await check(store('item.finished = true'))).faults).toEqual([]);
  }, 30_000);
});

describe('what proves a complaint', () => {
  it('may be one character, when it is a whole value', () => {
    expect(proven('2', '2', '')).toContain('The output has: 2');
    expect(proven('{ "open": 2 }', '2', '')).toContain('The output has: 2');
    expect(proven('{ "open": 2 }', '', '1')).toContain('The output has no: 1');
    for (const shown of ['12', '2.5', '-2', 'x2']) expect(proven(shown, '2', '')).toBeNull();
    expect(proven('[1, 2]', ',', '')).toBeNull();
    expect(proven('ok', '', ';')).toBeNull();
  });

  it('is a real id that was passed, never an empty, missing or whole thing', () => {
    const shown = (passed: unknown) => JSON.stringify({ passed, result: 1 });
    expect([0, 1, 'S-107'].map((id) => passedAnId(shown(id)))).toEqual([true, true, true]);
    expect([undefined, null, '', 'undefined', true, { id: 1 }, [1]].map((id) => passedAnId(shown(id)))).toEqual(Array(7).fill(false));
    expect(passedAnId('Call 1: countOpen()\n2')).toBe(false);
  });
});

describe('a fault in capitals only', () => {
  it('is a fault, and the same value written another way is not', async () => {
    await writeFile(path.join(root, 'names.js'), "export const initials = (name) => name.split(' ').map((word) => word[0]).join('');\n");
    const read = async (correct: string) => {
      mocked.mockImplementation(async (...args: unknown[]) => {
        const tool = (args[2] as ToolSpec[])[0]?.name ?? 'write';
        if (tool === 'write') return turn({ text: "import { show } from './codoptic-show.mjs';\nimport { it } from 'node:test';\nimport { initials } from '../names.js';\nit('probe', async () => { await show(() => initials('ada lovelace')); });\n", stopReason: 'end_turn' });
        if (tool === 'points_at_thing') return call(tool, { written: '', form_known: true });
        if (tool === 'read_result') return call(tool, { correct, correct_kind: 'string', found: 'al', verdict: 'wrong', wrong_part: 'al', missing_part: '', why: 'It must be in capitals.', taken_back: false });
        return call(tool, { words: '', left_open: false, in_comments: false });
      });
      return (await testIndependently({ session: { id: 'openai', model: 'm', apiKey: '' }, root, terminal, request: 'Write names.js: initials in capitals.', changed: ['names.js'], written: new Set(['names.js']), projectFiles: ['package.json', 'names.js', 'test/a.test.js'], points: [{ id: 'P1', requirement: 'initials are capitals', example: 'ada lovelace', expected: 'AL', asked: 'initials in capitals' }] })).status;
    };
    expect(await read('AL')).toBe('failed');
    expect(await read('"al"')).toBe('unavailable');
  }, 30_000);
});

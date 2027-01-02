import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ChatMessage, type ToolSpec } from '@/lib/agent/providers';
import { describedIn, missingFrom } from '../described';
import { faultsForAgent, independentRound, independentSummary, openPoint } from '../round';
import { definitionOf } from '../spec';
import type { IndependentResult } from '../tester';

// A goal to rebuild a backend from SPEC.md was called met with 28 of its 229 functions missing (2 January 2027).

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);
const call = (name: string, input: Record<string, unknown>): AssistantTurn => ({ text: '', toolCalls: [{ id: name, name, input }], stopReason: 'tool_use' });

const SPEC = `# Chat

Uses \`String(value)\` throughout.

### 1.1 \`runTurn(payload)\` (exported)

Calls \`clip\`.

- \`trim(value)\`: a helper.
- \`String(value).length\`: the size.

## 2. Exports and functions

- \`clip(turns)\`: keeps the last ten.
- \`secret(value)\` (internal): hides it.

## 3. Examples

\`\`\`
- \`notReal(x)\`: only an example
\`\`\`
| \`table(rows)\` | exported | draws it |
`;

let root = '';
beforeEach(async () => {
  mocked.mockReset();
  root = await mkdtemp(path.join(os.tmpdir(), 'described-'));
  await mkdir(path.join(root, 'src'));
});
afterEach(() => rm(root, { recursive: true, force: true }));

const put = (file: string, text: string) => writeFile(path.join(root, file), text);
const missing = async (files: string[]) => (await missingFrom(describedIn([{ path: 'SPEC.md', text: SPEC }]), { root, projectFiles: files })).map((item) => item.name);

describe('the functions a document describes', () => {
  it('are those a list item, heading or row introduces, with what the document says of other code calling them', () => {
    expect(describedIn([{ path: 'SPEC.md', text: SPEC }]).map(({ name, line, exported }) => [name, line, exported])).toEqual([
      ['runTurn', 5, 'itself'], ['trim', 9, false], ['clip', 14, 'listed'], ['secret', 15, false], ['table', 22, 'itself'],
    ]);
    expect(describedIn([{ path: 'SPEC.md', text: SPEC }]).map((item) => item.under)).toEqual(['Chat', 'Chat > 1.1 `runTurn(payload)` (exported)', 'Chat > 2. Exports and functions', 'Chat > 2. Exports and functions', 'Chat > 3. Examples']);
  });

  it('are missing when no source file has the name; a test that names one does not count', async () => {
    await put('src/chat.js', 'function trim(v) { return v; }\nfunction clip(t) { return t; }\nmodule.exports = { clip };\n');
    await put('src/chat.test.js', 'runTurn(); secret(); table();');
    expect(await missing(['src/chat.js', 'src/chat.test.js'])).toEqual(['runTurn', 'secret', 'table']);
  });

  it.each([
    ['export function runTurn() {}'], ['export const runTurn = () => 1;'], ['function runTurn() {}\nexport { runTurn };'], ['exports.runTurn = () => 1;'],
    ['function runTurn() {}\nmodule.exports = {\n  other,\n  runTurn,\n};'], ['module.exports = runTurn;'], ['export const { runTurn, other } = make();'],
  ])('count as there however they are exported: %s', async (code) => {
    await put('src/chat.js', code);
    expect(await missing(['src/chat.js'])).not.toContain('runTurn');
  });

  it('count as missing when the document says exported and the code keeps them to itself', async () => {
    await put('src/chat.js', 'function runTurn() {}\nmodule.exports = { other };');
    expect(await missing(['src/chat.js'])).toContain('runTurn');
  });

  it('are not looked for in a project without source files', async () => {
    expect(await missing(['SPEC.md'])).toEqual([]);
  });
});

describe('a round of the check', () => {
  const held: IndependentResult = { status: 'passed', points: [{ id: 'P1', requirement: 'r', example: 'e', expected: 'x' }], held: ['P1'], faults: [], open: [], probes: {}, outputs: {} };
  const round = async (code: string, prompt: string, wanted: Record<string, unknown>, before?: object) => {
    await put('SPEC.md', SPEC);
    await put('src/chat.js', code);
    const asked: string[] = [];
    mocked.mockImplementation(async (...args: unknown[]) => {
      const tool = (args[2] as ToolSpec[])[0]!.name;
      asked.push(`${tool}\n${(args[1] as ChatMessage[]).map((message) => message.content).join('\n')}`);
      return tool === 'documents_to_follow' ? call(tool, { documents: ['SPEC.md'], words: prompt }) : call(tool, { covers: '', wanted: wanted.wanted, words: wanted.words, names: wanted.names ?? [] });
    });
    const test = vi.fn(async () => held);
    const ctx = { ledger: new Map([['src/chat.js', { afterContent: code, beforeContent: '', existedBefore: true, deleted: false }]]), root, autonomy: 'auto', personSaid: [], agreedPoints: [], emit: () => undefined, emitRuntime: async () => undefined, runId: 'r', independent: before };
    const state = await independentRound(ctx as never, { session: {} as never, prompt, test: test as never });
    return { state: state!, test, asked };
  };
  const PART = 'function trim(v) { return v; }\nfunction clip(t) { return t; }\nmodule.exports = { clip };\n';

  it('sends back what the document says must be there and is not, before anything is called', async () => {
    const { state, test } = await round(PART, 'Rebuild the chat from SPEC.md', { wanted: 'whole_document', words: 'Rebuild the chat' });
    expect(state.result).toMatchObject({ status: 'failed', lacking: ['runTurn', 'table'] });
    expect(test).not.toHaveBeenCalled();
    expect(independentSummary(state.result)).toBe('Independent check: 2 functions the document describes are not there');
    const told = faultsForAgent(state.result);
    expect(told).toContain('SPEC.md line 5: ### 1.1 `runTurn(payload)` (exported)');
    // A helper may have another name: it is mentioned, not demanded.
    expect(told).toMatch(/another name or form is fine:\nsecret/);
  });

  it('asks nothing and calls the code when everything is there', async () => {
    const { test, asked } = await round(`${PART}exports.runTurn = 1;\nexports.table = 1;`, 'Rebuild the chat from SPEC.md, all of it', {});
    expect(test).toHaveBeenCalledOnce();
    expect(asked).toEqual([]);
  });

  it.each([
    ['a small fix beside the document', 'Fix clip so it follows SPEC.md', { wanted: 'nothing', words: '' }],
    ['another part of it', 'Write only the clip function of SPEC.md', { wanted: 'one_part', words: 'only the clip function', names: ['clip'] }],
    ['words the request does not have', 'Make clip follow SPEC.md please', { wanted: 'whole_document', words: 'build everything from scratch now' }],
  ])('demands nothing for %s', async (_, prompt, wanted) => {
    const { state, test } = await round(PART, prompt, wanted);
    expect(test).toHaveBeenCalledOnce();
    expect(state.result.status).toBe('passed');
  });

  it('demands only what two answers, given apart, both name', async () => {
    let asked = 0;
    const { state } = await round(PART, 'Write the chat part of SPEC.md', { get wanted() { return 'one_part'; }, words: 'Write the chat part', get names() { return (asked += 1) === 1 ? ['runTurn', 'table'] : ['runTurn']; } });
    expect(state.result.lacking).toEqual(['runTurn']);
  });

  it('does not count towards giving up while less is missing each time, and keeps the points already agreed', async () => {
    const earlier = { result: { ...held, status: 'failed' as const }, mark: 'x', rounds: 2 };
    const first = await round(PART, 'Rebuild it all from SPEC.md', { wanted: 'whole_document', words: 'Rebuild it all' }, earlier);
    expect(first.state).toMatchObject({ rounds: 2, called: { points: held.points } });
    const second = await round(`${PART}exports.table = 1;`, 'Rebuild it all from SPEC.md', { wanted: 'whole_document', words: 'Rebuild it all' }, first.state);
    expect(second.state).toMatchObject({ rounds: 2, result: { lacking: ['runTurn'] } });
    const stuck = await round(`${PART}exports.table = 2;`, 'Rebuild it all from SPEC.md', { wanted: 'whole_document', words: 'Rebuild it all' }, second.state);
    expect(stuck.state.rounds).toBe(3);
    const done = await round(`${PART}exports.table = 1; exports.runTurn = 1;`, 'Rebuild it all from SPEC.md', {}, stuck.state);
    expect((done.test.mock.calls[0] as unknown[])[0]).toMatchObject({ previous: { points: held.points } });
  });
});

describe('where an open point comes from', () => {
  const point = { id: 'P1', requirement: 'GET / gives 503', example: '', expected: '', asked: 'Without client, GET / returns 503', passage: 'the section' };
  const result: IndependentResult = { status: 'passed', points: [point], held: [], faults: [], open: ['P1'], probes: {}, outputs: {}, documents: ['SPEC.md'] };
  it.each([
    ['the followed document', result, 'Rebuild it from SPEC.md', true],
    ['the request, though a passage was put beside it', result, 'Without client, GET / returns 503. See SPEC.md.', false],
    ['no document that is followed', { ...result, documents: [] }, 'Rebuild it', false],
  ])('is %s', (_, from, request, ofDocument) => {
    expect(openPoint('GET / gives 503', from, request)).toEqual({ point: 'GET / gives 503', words: point.asked, ofDocument });
  });
});

describe('what a document says about a call', () => {
  const modes = '# Sizes\n\nSizes are the strings `small` and `medium`.\n\n## Helpers\n\n- `readSize(text)`: trims and lower-cases.\n  - Anything else becomes `medium`.\n- `other(x)`: no.\n\nSee `readSize(text)`.\n';
  it('is the list item that introduces it, with what stands under it', () => {
    expect(definitionOf([{ path: 'S.md', text: modes }], 'readSize')).toBe('- `readSize(text)`: trims and lower-cases.\n  - Anything else becomes `medium`.');
  });
  it('is nothing when the document only mentions it', () => {
    expect(definitionOf([{ path: 'S.md', text: 'Call `readSize(text)` first.' }], 'readSize')).toBeUndefined();
  });
});

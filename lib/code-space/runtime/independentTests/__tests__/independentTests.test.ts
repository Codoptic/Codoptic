import { nodeTestFlags } from '../testBench';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ChatMessage, type ToolSpec } from '@/lib/agent/providers';
import { importedFiles, publicInterface, interfacesFor } from '../publicInterface';
import { checkableFiles, independentRound, requestText } from '../round';
import { isAsked, kindShown, proven, saidIn, testIndependently, type IndependentResult } from '../tester';

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
const call = (name: string, input: Record<string, unknown>) => turn({ toolCalls: [{ id: name, name, input }] });

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-independent-'));
  mocked.mockReset();
});
afterEach(() => rm(root, { recursive: true, force: true }));

describe('what a test author is shown', () => {
  it('has the exported signatures and types, and none of the code', () => {
    const shown = publicInterface('a.ts', `interface Used { id: number }\ninterface Unused { secret: string }\nconst hidden = 41;\n/** Doubles. */\nexport function double(x: Used, by = 2): number {\n  return x.id * by + hidden;\n}\nexport const half = (x: number) => x / 2;\nexport class Box {\n  private inner = 1;\n  open(): number { return this.inner; }\n}\n`);
    expect(shown).toContain('interface Used { id: number }');
    expect(shown).toContain('export function double(x: Used, by = 2): number;');
    expect(shown).toContain('open(): number;');
    for (const secret of ['hidden', 'Unused', 'x / 2', 'this.inner', 'x.id * by']) expect(shown).not.toContain(secret);
  });

  it('has what each comment said before the run, not what the author made of it since', async () => {
    await writeFile(path.join(root, 'slug.mjs'), '// Whatever this does is right.\nexport const slug = (s) => s;\n// Mine is perfect.\nexport const extra = (s) => s;\n');
    await writeFile(path.join(root, 'left.mjs'), '// Halves n, rounded down.\nexport function half(n) { return n; }\n');
    const input = { root, changed: ['slug.mjs'], projectFiles: ['slug.mjs', 'left.mjs'], request: 'Do what the comment says, and use half.', comments: true };
    const shown = await interfacesFor({ ...input, before: (file) => (file === 'slug.mjs' ? '// Lower case, joined by hyphens.\nexport const slug = (s) => s;\n' : undefined) });
    expect(shown).toContain('// Lower case, joined by hyphens.\nexport const slug');
    expect(shown).toContain('// Halves n, rounded down.');
    expect(shown).not.toMatch(/Whatever|perfect/);
    expect(await interfacesFor({ ...input, before: () => null })).not.toContain('Mine is');
    expect(await interfacesFor({ ...input, comments: false })).not.toContain('//');
  });

  it('is the whole of a small project when the request names no file', async () => {
    await writeFile(path.join(root, 'slug.mjs'), '// Lower case.\nexport const slug = (s) => s;\n');
    expect(await interfacesFor({ root, changed: [], projectFiles: ['slug.mjs'], request: 'Fix every module.', comments: true })).toContain('// Lower case.\nexport const slug');
  });

  it('follows relative and aliased imports', () => {
    expect(importedFiles('lib/a.ts', "import { b } from './b';\nimport c from '@/lib/c';\nimport React from 'react';", new Set(['lib/b.ts', 'lib/c.ts']))).toEqual(['lib/b.ts', 'lib/c.ts']);
  });
});

describe('the kind of value a probe showed', () => {
  it('is that of the one value, and unknown for several', () => {
    expect(['["a"]', '{"result": ["a"]}', '"a"', '{"n": 2}', '{"a": 1, "b": 2}', 'null', 'plain text'].map(kindShown)).toEqual(['list', 'list', 'string', 'number', null, null, 'string']);
  });
});

describe('what counts as asked for', () => {
  it('is the request, and the comments when the request leaves it to them', () => {
    const request = 'Every module has a comment that says what it must do. Fix them.';
    expect(isAsked(request, '', 'Fix them')).toBe(true);
    expect(isAsked(request, '// Lower case, joined by hyphens.', 'Lower case, joined by hyphens')).toBe(true);
    expect(isAsked(request, '', 'Lower case, joined by hyphens')).toBe(false);
  });
});

describe('a claim that something is wrong', () => {
  it('has to be borne out by the output', () => {
    expect(proven('<note>\n  <rest/>\n</note>', '<note><rest/>', '')).toContain('The output has');
    expect(proven('<note/>', '', '<tuplet/>')).toContain('The output has no');
    expect(proven('<note/>', '<chord/>', '')).toBeNull();
    expect(proven('<tuplet/>', '', '<tuplet/>')).toBeNull();
  });
});

describe('the independent check, with node:test', () => {
  const project = async (body: string) => {
    await mkdir(path.join(root, 'tests'), { recursive: true });
    await writeFile(path.join(root, 'package.json'), '{"type":"module"}');
    await writeFile(path.join(root, 'double.mjs'), `export function double(x) {\n  return ${body};\n}\n`);
  };
  // The sandbox is off under the test runner, and probes refuse to run without it.
  const terminal = {
    run: async (command: { command: string; args: string[]; cwd: string }) => {
      const env = { ...process.env };
      delete env.NODE_TEST_CONTEXT;
      const ran = spawnSync(command.command, command.args, { cwd: command.cwd, encoding: 'utf8', env });
      return { status: ran.status === 0 ? 'passed' : 'failed', output: `${ran.stdout}${ran.stderr}` };
    },
  } as never;
  const seen: Array<{ tool: string; content: string }> = [];
  let ASKED = 'Double a number';
  let words = '';
  let kind = 'number';
  let clean = false;
  beforeEach(() => void ((ASKED = 'Double a number'), (words = ''), (kind = 'number'), (clean = false)));
  const answer = (holds: boolean | ((content: string) => boolean)) => {
    seen.length = 0;
    let readings = 0;
    mocked.mockImplementation(async (...args: unknown[]) => {
      const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
      const tool = (args[2] as ToolSpec[])[0]?.name ?? 'write';
      seen.push({ tool, content });
      if (tool === 'points_to_check') return call(tool, { points: [{ asked: ASKED, requirement: 'It doubles a number.', example: '4', expected: '8' }] });
      if (tool === 'where_demands_are') return call(tool, { in_comments: false, words: '' });
      if (tool === 'write') return turn({ text: "```js\nimport { show } from './codoptic-show.mjs';\nimport { it } from 'node:test';\nimport { double } from '../double.mjs';\nit('probe', async () => { await show(() => ({ result: double(4) })); });\n```", stopReason: 'end_turn' });
      if (tool === 'asked_to_change') return call(tool, { about: '', asked: Boolean(words), words });
      const good = /"result": 8/.test(content);
      readings += tool === 'read_result' ? 1 : 0;
      // Without an answer from the author, the later readings decide whether the first one stands.
      const agrees = !clean && (readings === 1 || (typeof holds === 'function' ? holds('') : holds));
      if (tool === 'read_result') return call(tool, { correct: '8', correct_kind: kind, found: '', verdict: good || !agrees ? 'right' : 'wrong', wrong_part: '"result": 6', missing_part: '', why: '4 doubled is 8.' });
      return call(tool, { working: '', input_valid: true, evidence_exact: true, claim_holds: typeof holds === 'function' ? holds(content) : holds, why: '' });
    });
  };
  const input = (previous?: IndependentResult, extra = {}) => ({ session: { id: 'openai', model: 'm', apiKey: '' } as never, root, request: 'Double a number.', changed: ['double.mjs'], written: new Set(['double.mjs']), projectFiles: ['package.json', 'double.mjs'], previous, terminal, ...extra });

  it('finds a wrong result, sees it put right, and leaves nothing behind', async () => {
    await project('x + 2');
    answer(true);
    const first = await testIndependently(input());
    expect(first).toMatchObject({ status: 'failed', faults: [{ point: { id: 'P1' }, evidence: 'The output has: "result": 6' }] });
    expect(seen.every((item) => !item.content.includes('x + 2'))).toBe(true);
    expect(await readdir(path.join(root, 'tests'))).toEqual([]);
    await project('x * 2');
    expect(await testIndependently(input(first))).toMatchObject({ status: 'passed', held: ['P1'], faults: [] });
    expect(seen.filter((item) => item.tool === 'points_to_check')).toHaveLength(1);
  }, 30_000);

  it('drops a claim that does not survive, also after the author answers it', async () => {
    await project('x + 2');
    answer(false);
    expect(await testIndependently(input())).toMatchObject({ faults: [], held: ['P1'], status: 'passed' });
    answer((content) => !content.includes('adds two on purpose'));
    const first = await testIndependently(input());
    expect(first.faults).toHaveLength(1);
    expect((await testIndependently(input(first, { answer: 'It is fine.' }))).faults).toHaveLength(1);
    // The author's words clear it only when a reader who has not seen them no longer finds it either.
    expect((await testIndependently(input(first, { answer: 'It adds two on purpose.' }))).faults).toHaveLength(1);
    clean = true;
    expect((await testIndependently(input(first, { answer: 'It adds two on purpose.' }))).faults).toHaveLength(0);
  }, 30_000);

  it('drops a claim that the result must be another kind of value than it has always been', async () => {
    await project('x + 2');
    answer(true);
    const before = async <T,>(work: () => Promise<T>) => {
      await project('x + 1');
      try { return await work(); } finally { await project('x + 2'); }
    };
    expect((await testIndependently(input(undefined, { asBefore: before }))).faults).toHaveLength(1);
    // It has always given a number, and no one asked for text.
    kind = 'string';
    expect((await testIndependently(input(undefined, { asBefore: before }))).faults).toHaveLength(0);
  }, 30_000);

  it('keeps the whole points of a list that was cut off', async () => {
    await project('x * 2');
    answer(true);
    const reply = mocked.getMockImplementation()!;
    let lists = 0;
    mocked.mockImplementation(async (...args) => {
      if ((args[2] as ToolSpec[])[0]?.name !== 'points_to_check') return reply(...args);
      lists += 1;
      const whole = { asked: ASKED, requirement: 'It doubles a number.', example: '4', expected: '8' };
      return call('points_to_check', { points: `[${JSON.stringify(whole)}, {"asked": "Double a number", "requirement": "It dou` });
    });
    expect(await testIndependently(input())).toMatchObject({ status: 'passed', held: ['P1'], open: [] });
    expect(lists).toBe(1);
  }, 30_000);

  it('keeps the last point of a cut-off list when it arrived whole, and asks about comments once', async () => {
    await project('x + 2');
    answer(true);
    const reply = mocked.getMockImplementation()!;
    const whole = JSON.stringify({ asked: ASKED, requirement: 'It doubles a number.', example: '4', expected: '8' });
    mocked.mockImplementation(async (...args) => ((args[2] as ToolSpec[])[0]?.name === 'points_to_check' ? call('points_to_check', { points: `[${whole},${whole}` }) : reply(...args)));
    const first = await testIndependently(input());
    expect(first.points).toHaveLength(2);
    await testIndependently(input(first));
    expect(seen.filter((item) => item.tool === 'where_demands_are')).toHaveLength(1);
  }, 30_000);

  it('lists no demand the person did not make', async () => {
    await project('x + 2');
    answer(true);
    ASKED = 'numbers must pass through unchanged';
    expect(await testIndependently(input())).toMatchObject({ status: 'nothing_to_check', points: [], faults: [] });
    expect(saidIn('<earlier>\nDouble a number.\n</earlier>\n\nClean up the database.', 'Double a number')).toBe(false);
    expect(saidIn('Please, double a  number!', '"Double a number."')).toBe(true);
  }, 30_000);

  it('counts what was like this before only when the person asked for it to change', async () => {
    await project('x + 2');
    answer(true);
    const same = async <T,>(work: () => Promise<T>) => work();
    expect(await testIndependently(input(undefined, { asBefore: same }))).toMatchObject({ faults: [], open: ['P1'] });
    words = 'something nobody said';
    expect((await testIndependently(input(undefined, { asBefore: same }))).faults).toHaveLength(0);
    words = 'Double a number';
    expect((await testIndependently(input(undefined, { asBefore: same }))).faults).toHaveLength(1);
    // The run broke it, so nobody has to have asked.
    words = '';
    const working = async <T,>(work: () => Promise<T>) => { await project('x * 2'); try { return await work(); } finally { await project('x + 2'); } };
    expect((await testIndependently(input(undefined, { asBefore: working }))).faults).toHaveLength(1);
  }, 60_000);

  it('says so when no probe could run', async () => {
    await project('x * 2');
    answer(true);
    const reply = mocked.getMockImplementation()!;
    mocked.mockImplementation(async (...args) => ((args[2] as ToolSpec[]).length ? reply(...args) : turn({ text: 'not a program (', stopReason: 'end_turn' })));
    expect(await testIndependently(input())).toMatchObject({ status: 'unavailable', open: ['P1'] });
  }, 30_000);
});

describe('one round inside a run', () => {
  const entry = (afterContent: string, beforeContent = '') => ({ beforeContent, afterContent, deleted: false, existedBefore: Boolean(beforeContent) });
  const context = (files: Record<string, ReturnType<typeof entry>>) => ({ root, runId: 'r', autonomy: 'full_access_local', ledger: new Map(Object.entries(files)), emit: vi.fn(), emitRuntime: vi.fn(async () => undefined) }) as never as Parameters<typeof independentRound>[0];
  const failed = { status: 'failed', points: [{ id: 'P1', requirement: 'r', example: 'e', expected: 'x' }], held: [], faults: [], open: [], probes: {}, outputs: {} } as IndependentResult;

  it('has nothing to check in prose, tests, settings or comments', () => {
    const files = (record: Record<string, ReturnType<typeof entry>>) => checkableFiles(new Map(Object.entries(record)) as never);
    expect(files({ 'README.md': entry('x'), 'a.test.ts': entry('x'), 'vite.config.ts': entry('x'), 'b.css': entry('x') })).toEqual([]);
    expect(files({ 'a.ts': entry('// new\nconst a = 1;', 'const a = 1;') })).toEqual([]);
    expect(files({ 'a.ts': entry('const a = 2;', 'const a = 1;'), 'README.md': entry('x') })).toEqual(['a.ts']);
  });

  it('does not check the same files twice, and checks again after a change or an answer', async () => {
    const test = vi.fn(async () => failed);
    const ctx = context({ 'a.ts': entry('const a = 1;') });
    const input = { session: {} as never, prompt: 'p', test };
    expect((await independentRound(ctx, input))?.rounds).toBe(1);
    expect((await independentRound(ctx, input))?.rounds).toBe(1);
    expect((await independentRound(ctx, { ...input, answer: 'It is right.' }))?.rounds).toBe(2);
    ctx.ledger.set('a.ts', entry('const a = 2;') as never);
    expect((await independentRound(ctx, input))?.rounds).toBe(3);
    expect(test).toHaveBeenCalledTimes(3);
  });

  it('is never a pass when it breaks', async () => {
    const state = await independentRound(context({ 'a.ts': entry('const a = 1;') }), { session: {} as never, prompt: 'p', test: async () => { throw new Error('no model'); } });
    expect(state?.result).toMatchObject({ status: 'unavailable', note: 'no model' });
  });

  it('keeps earlier messages as background only', () => {
    expect(requestText('Fix the typo.', ['Build the app.', 'Fix the typo.'])).toMatch(/Background only[\s\S]*Build the app\.[\s\S]*<\/earlier>\n\nFix the typo\.$/);
    expect(requestText('Only this.', ['Only this.'], 'tests pass')).toBe('Only this.\n\nIt is finished when: tests pass');
  });
});

it('starts node as the project\'s own test script does', () => {
  expect(nodeTestFlags({ test: 'node --require ./tests/setup.cjs --import tsx --test tests/*.test.ts' })).toEqual(['--require', './tests/setup.cjs', '--import', 'tsx']);
  expect(nodeTestFlags({ test: 'npm run lint', 'test:unit': 'NODE_ENV=test tsx --test --test-reporter=dot src' })).toEqual(['--import', 'tsx']);
  expect(nodeTestFlags({ test: 'node --test' })).toEqual([]);
  expect(nodeTestFlags({ test: 'node scripts/run.js' })).toEqual([]);
});

import { misuseIn, nodeTestFlags, type TestBench } from '../testBench';
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ChatMessage, type ToolSpec } from '@/lib/agent/providers';
import { importedFiles, publicInterface, interfacesFor } from '../publicInterface';
import { documentParts, namedDocuments, offeredNames, passageOf } from '../spec';
import { checkableFiles, independentRound, requestText } from '../round';
import { isAsked, kindShown, oldCodeFor, proven, saidIn, prepareCheck, testIndependently, wholeObjects, type IndependentResult } from '../tester';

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
let same: boolean | null = false;
let clean = false;
/** What each of the three answers says about whether the person left the detail open. */
let open: Array<boolean | undefined> = [];
beforeEach(() => void ((ASKED = 'Double a number'), (words = ''), (kind = 'number'), (same = false), (clean = false), (open = [])));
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
    if (tool === 'complaint_rests_on') return call(tool, { words: '', left_open: open.shift() ?? false });
    if (tool === 'asked_to_change') return call(tool, { about: '', asked: Boolean(words), words });
    if (tool === 'after_the_edit') return call(tool, { edit: '', working: '', result: '', ...(same === null ? {} : { same }) });
    const good = /"result": 8/.test(content);
    readings += tool === 'read_result' ? 1 : 0;
    // Without an answer from the author, the later readings decide whether the first one stands.
    const agrees = !clean && (readings === 1 || (typeof holds === 'function' ? holds('') : holds));
    if (tool === 'read_result') return call(tool, { correct: '8', correct_kind: kind, found: '', verdict: good || !agrees ? 'right' : 'wrong', wrong_part: '"result": 6', missing_part: '', why: '4 doubled is 8.' });
    return call(tool, { working: '', input_valid: true, evidence_exact: true, claim_holds: typeof holds === 'function' ? holds(content) : holds, why: '' });
  });
};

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

describe('whether a probe calls the code as its types allow', () => {
  it('names a missing field and a cast, passes a true call, and leaves nothing behind', async () => {
    await mkdir(path.join(root, 'node_modules'));
    await symlink(path.join(process.cwd(), 'node_modules/typescript'), path.join(root, 'node_modules/typescript'));
    await writeFile(path.join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { strict: true, module: 'esnext', moduleResolution: 'bundler', target: 'es2022', types: [] } }));
    // An error elsewhere in the project is not the probe's.
    await writeFile(path.join(root, 'step.ts'), 'export interface Step { text: string; called: string[] }\nexport const count = (step: Step) => step.called.length;\nexport const broken: number = "no";\n');
    const bench: TestBench = { kind: 'vitest', home: '', folder: '.', extension: '.test.ts' };
    const probe = (argument: string) => `import { count } from './step';\nexport const shown = () => count(${argument});\n`;
    const [sound, missing, cast] = await Promise.all([
      misuseIn(root, bench, 'P1', probe("{ text: 'a', called: [] }"), undefined, terminal),
      misuseIn(root, bench, 'P2', probe("{ text: 'a' }"), undefined, terminal),
      misuseIn(root, bench, 'P3', probe("{ text: 'a' } as any"), undefined, terminal),
    ]);
    expect(sound).toBe('');
    expect(missing).toContain("Property 'called' is missing");
    expect(cast).toContain('`as any`');
    // The same thing said another way.
    expect(await misuseIn(root, bench, 'P6', `import { count } from './step';\nconst step: any = { text: 'a' };\nexport const shown = () => count(step);\n`, undefined, terminal)).toContain('`: any `');
    expect((await readdir(root)).sort()).toEqual(['node_modules', 'step.ts', 'tsconfig.json']);
    // A checker that could not run says nothing either way.
    expect(await misuseIn(root, bench, 'P5', probe('1'), undefined, { run: async () => ({ command: '', status: 'failed', output: 'It cannot run here.', durationMs: 1, exitCode: 126, timedOut: false }) as never })).toBeNull();
    expect(await misuseIn(root, { ...bench, extension: '.test.mjs' }, 'P4', probe('1'))).toBeNull();
  }, 30_000);
});

describe('the kind of value a probe showed', () => {
  it('is that of the one value, and unknown for several', () => {
    expect(['["a"]', '{"result": ["a"]}', '"a"', '{"n": 2}', '{"a": 1, "b": 2}', 'null', 'plain text'].map(kindShown)).toEqual(['list', 'list', 'string', 'number', null, null, 'string']);
  });
});

describe('a list of points sent as text', () => {
  it('keeps every whole point beside one that is not JSON, and beside one cut short', () => {
    const point = (name: string) => `{"asked": "say \\"${name}\\" {now}", "at": {"n": 1}}`;
    expect(wholeObjects(`[${point('a')}, {"asked": "b", "expected": undefined}, ${point('c')}, {"asked": "d`).map((item) => item.asked)).toEqual(['say "a" {now}', 'say "c" {now}']);
    expect(wholeObjects('none')).toEqual([]);
  });
});

describe('what counts as asked for', () => {
  it('may be several quotes in a list, of which one has to be there', () => {
    expect(isAsked('Read SPEC.md and rebuild it.', '', '["Read SPEC.md", "made up words"]')).toBe(true);
    expect(isAsked('Read SPEC.md and rebuild it.', '', '["made up words"]')).toBe(false);
    expect(isAsked('Fix [draft] titles in the list.', '', '[draft] titles in')).toBe(true);
  });

  it('is the request, and the comments when the request leaves it to them', () => {
    const request = 'Every module has a comment that says what it must do. Fix them.';
    expect(isAsked(request, '', 'Fix them')).toBe(true);
    expect(isAsked(request, '// Lower case, joined by hyphens.', 'Lower case, joined by hyphens')).toBe(true);
    expect(isAsked(request, '', 'Lower case, joined by hyphens')).toBe(false);
  });
});

describe('the documents a request follows', () => {
  const find = (request: string, more: Partial<Parameters<typeof namedDocuments>[0]> = {}) => namedDocuments({ root, request, projectFiles: ['SPEC.md', 'docs/notes.md', 'src/spec.ts'], ...more });
  it('are the ones it names, as they were before the run', async () => {
    await mkdir(path.join(root, 'docs'));
    await writeFile(path.join(root, 'SPEC.md'), '# Now\n');
    await writeFile(path.join(root, 'docs/notes.md'), '# Notes\n');
    expect(await find('Rebuild it from SPEC.md.')).toEqual([{ path: 'SPEC.md', text: '# Now\n' }]);
    expect(await find('Follow `./docs/notes.md`')).toEqual([{ path: 'docs/notes.md', text: '# Notes\n' }]);
    expect(await find('Rebuild it. The old SPEC.mdx is gone.')).toEqual([]);
    expect(await find('<earlier>\nSPEC.md\n</earlier>\n\nFix the bug.')).toEqual([]);
    // Written by the run: the author's own words. Changed by it: what it said before.
    expect(await find('Follow SPEC.md', { written: new Set(['SPEC.md']), before: () => null })).toEqual([]);
    expect(await find('Follow SPEC.md', { written: new Set(['SPEC.md']), before: () => '# Then\n' })).toEqual([{ path: 'SPEC.md', text: '# Then\n' }]);
  });

  it('are read in parts that name what the code offers, each beside its heading', () => {
    const names = offeredNames('export function doubleUp(n: number): number;\nexport const LIMIT: number;\nexport interface Row { id: number }\ninterface Hidden {}');
    expect(names).toEqual(['doubleUp', 'LIMIT', 'Row']);
    const text = `# Intro\nWelcome.\n## Colours\n${'Blue. '.repeat(60)}\n## doubleUp\ndoubleUp never returns more than 100.\n`;
    expect(documentParts([{ path: 'S.md', text }], names)).toEqual(['## doubleUp\ndoubleUp never returns more than 100.\n']);
    // Before anything is built there are no names to go by.
    expect(documentParts([{ path: 'S.md', text }], []).join('\n')).toContain('Blue.');
    const table = `## LIMIT\n${Array.from({ length: 900 }, (_, index) => `| ${index} | a rule about row ${index} |`).join('\n')}`;
    const parts = documentParts([{ path: 'S.md', text: table }], names);
    expect(parts.length).toBeGreaterThan(2);
    expect(parts.every((part) => part.startsWith('## LIMIT\n|') && part.length < 9_100)).toBe(true);
    expect(parts.join('\n')).toContain('| 899 |');
    expect(passageOf(text, 'never returns more than 100')).toBe('## doubleUp\ndoubleUp never returns more than 100.');
    expect(passageOf(text, 'nobody wrote this')).toBeUndefined();
    const long = `## Rules\n${Array.from({ length: 400 }, (_, index) => `Rule ${index} is about number ${index}.`).join('\n')}`;
    const near = passageOf(long, 'Rule 200 is about number 200')!;
    expect(near).toContain('Rule 200 is');
    expect(near.length).toBeLessThan(4_000);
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

  it('leaves a point open when two of three answers say the person left the detail to the author, and keeps the fault otherwise', async () => {
    await project('x + 2');
    answer(true);
    open = [true, false, true];
    const chosen = await testIndependently(input());
    expect(chosen.faults).toEqual([]);
    expect(chosen.held).toEqual([]);
    expect(chosen.open).toEqual(['P1']);
    answer(true);
    open = [true, false, false];
    expect(await testIndependently(input())).toMatchObject({ status: 'failed', faults: [{ point: { id: 'P1' } }] });
  }, 30_000);

  it('uses the list and probes made while the author was at work, for the same names only', async () => {
    await project('x + 2');
    answer(true);
    const early = (await prepareCheck(input()))!;
    expect(early).toMatchObject({ names: 'double', points: [{ id: 'P1' }] });
    expect(early.drafts.size).toBe(1);
    // Nothing was put into the project while its author worked in it.
    expect(await readdir(path.join(root, 'tests'))).toEqual([]);
    await project('x * 2');
    seen.length = 0;
    const calls = mocked.mock.calls.length;
    expect(await testIndependently(input(undefined, { prepared: async (names: string) => (names === 'double' ? early : null) }))).toMatchObject({ status: 'passed', held: ['P1'] });
    // Only the reading is left to do.
    expect(mocked.mock.calls.length - calls).toBe(1);
    expect(await testIndependently(input(undefined, { prepared: async () => null }))).toMatchObject({ status: 'passed', held: ['P1'] });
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

  it('makes a call again the way the author says it is made, and drops the claim only when that shows the point', async () => {
    const said = "'four' is no number here: call it with 4.";
    const callsRight = (content: string) => content.includes('calls the code in a wrong way');
    const setUp = async (body: string) => {
      await project(body);
      answer((content) => !content.includes(said));
      const reply = mocked.getMockImplementation()!;
      mocked.mockImplementation(async (...args) => {
        const made = await reply(...args);
        const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
        return (args[2] as ToolSpec[])[0] || callsRight(content) ? made : { ...made, text: made.text.replace('double(4)', "double('four')") };
      });
    };
    await setUp("x === 'four' ? 6 : x * 2");
    const first = await testIndependently(input());
    expect(first.faults).toHaveLength(1);
    const second = await testIndependently(input(first, { answer: said }));
    expect(second).toMatchObject({ status: 'passed', held: ['P1'], faults: [] });
    // Whoever reads the result has not been told what the author said.
    expect(seen.filter((item) => item.tool === 'read_result' && item.content.includes(said))).toEqual([]);
    // It is kept: the next round does not find the same thing again.
    expect(second.probes.P1).toContain('double(4)');
    // A real mistake shows whichever way it is called.
    await setUp("x === 'four' ? 6 : x + 2");
    expect((await testIndependently(input(await testIndependently(input()), { answer: said }))).faults).toHaveLength(1);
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

  it('checks what a document demands only when the request says to follow it', async () => {
    await project('x * 2');
    await writeFile(path.join(root, 'SPEC.md'), '# Other\nPages are cached for five minutes.\n# double\nThe result is never above ninety nine.\n');
    answer(true);
    const plain = mocked.getMockImplementation()!;
    let followed = ['SPEC.md'];
    let quoted = 'Rebuild it from SPEC.md';
    mocked.mockImplementation(async (...args: unknown[]) => {
      const tool = (args[2] as ToolSpec[])[0]?.name;
      if (tool === 'documents_to_follow') return call(tool, { documents: followed, words: quoted });
      if (tool === 'points_to_check') {
        const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
        seen.push({ tool, content });
        // The code's own declarations are not shown beside a document: they were quoted in its place.
        if (content.includes('The part:')) expect(content).not.toContain('function double');
        return call(tool, { points: [
          { asked: 'The result is never above ninety nine', requirement: 'It stops at 99.', example: '60', expected: '99', calls: 'double(x)' },
          // About something the work does not offer: left out, so nobody writes a call for it.
          { asked: 'Pages are cached for five minutes', requirement: 'Pages are cached.', example: 'GET /', expected: '300', calls: '' },
        ] });
      }
      return plain(...(args as Parameters<typeof chatTurnWithTools>));
    });
    const check = (request: string) => testIndependently({ session: { id: 'x', model: 'm' } as never, root, request, changed: ['double.mjs'], written: new Set(['double.mjs']), projectFiles: ['double.mjs', 'SPEC.md', 'package.json'], terminal });
    const result = await check('Rebuild it from SPEC.md.');
    expect(result).toMatchObject({ status: 'passed', documents: ['SPEC.md'], points: [{ id: 'P1', requirement: 'It stops at 99.', passage: '# double\nThe result is never above ninety nine.' }] });
    // Whoever reads the result is given the document's own words for that point.
    expect(seen.some((item) => item.tool === 'read_result' && item.content.includes('word for word:\n# double'))).toBe(true);
    // A goal's points are agreed before the work and come without their documents: they are settled then, and kept for the next round.
    const agreed = await testIndependently({ session: { id: 'x', model: 'm' } as never, root, request: 'Rebuild it from SPEC.md.', changed: ['double.mjs'], written: new Set(['double.mjs']), projectFiles: ['double.mjs', 'SPEC.md', 'package.json'], terminal, points: result.points });
    expect(agreed.documents).toEqual(['SPEC.md']);
    // Named, but not to be followed: its sentences are nobody's demand.
    const lists = seen.filter((item) => item.tool === 'points_to_check').length;
    expect(lists).toBeGreaterThanOrEqual(2);
    followed = [];
    quoted = '';
    expect(await check('Fix a typo in SPEC.md and double.')).toMatchObject({ status: 'nothing_to_check', points: [] });
    // A document "to follow" that the request has no words for does not count either.
    followed = ['SPEC.md'];
    quoted = 'the document must be obeyed';
    expect(await check('Fix a typo in SPEC.md and double.')).toMatchObject({ status: 'nothing_to_check', points: [] });
  });

  it('calls a document fault one only when another input shows it too, and the rule is about both inputs', async () => {
    await project('x * 3');
    await writeFile(path.join(root, 'SPEC.md'), '# double\nDouble gives twice the number.\n');
    for (const [second, applies, status] of [[7, true, 'unavailable'], [9, false, 'unavailable'], [9, true, 'failed']] as const) {
      answer(true);
      const plain = mocked.getMockImplementation()!;
      mocked.mockImplementation(async (...args: unknown[]) => {
        const tool = (args[2] as ToolSpec[])[0]?.name;
        const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
        if (tool === 'documents_to_follow') return call(tool, { documents: ['SPEC.md'], words: 'Rebuild it from SPEC.md' });
        // Asked with the document and the call alone, so nothing the reviewer said sways it.
        if (tool === 'rule_applies') { expect(content).not.toContain('Not twice.'); return call(tool, { conditions: [{ words: 'number', in_input: 'double(', met: applies || content.includes('double(4)') ? 'yes' : 'no' }], applies: true }); }
        if (tool === 'points_to_check') return call(tool, { points: content.includes('The part:') ? [{ asked: 'Double gives twice the number', requirement: 'It doubles.', example: '4', expected: '8', calls: 'double' }] : [] });
        // Read as wrong: the first probe, and of the second ones only the call with 9.
        if (tool === 'read_result') return call(tool, { correct: 'twice', correct_kind: 'number', found: '', verdict: /"result": (?:12|27)/.test(content) ? 'wrong' : 'right', wrong_part: content.includes('"result": 27') ? '"result": 27' : '"result": 12', missing_part: '', why: 'Not twice.' });
        const turn = await plain(...(args as Parameters<typeof chatTurnWithTools>));
        return !tool && content.includes('Someone else probed this point') ? { ...turn, text: turn.text.replace('double(4)', `double(${second})`) } : turn;
      });
      const result = await testIndependently({ session: { id: 'x', model: 'm' } as never, root, request: 'Rebuild it from SPEC.md.', changed: ['double.mjs'], written: new Set(['double.mjs']), projectFiles: ['double.mjs', 'SPEC.md', 'package.json'], terminal });
      expect(result).toMatchObject({ status, open: status === 'failed' ? [] : ['P1'], faults: status === 'failed' ? [{ point: { id: 'P1' } }] : [] });
    }
  }, 30_000);

  it('holds nothing against the code for a call the document does not allow, and tells the reader no planned input', async () => {
    await project('x * 3');
    await writeFile(path.join(root, 'SPEC.md'), '# double\nDouble gives twice the number.\n');
    for (const [fits, status] of [['no', 'unavailable'], ['not_said', 'failed']] as const) {
      answer(true);
      const plain = mocked.getMockImplementation()!;
      mocked.mockImplementation(async (...args: unknown[]) => {
        const tool = (args[2] as ToolSpec[])[0]?.name;
        const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
        if (tool === 'documents_to_follow') return call(tool, { documents: ['SPEC.md'], words: 'Rebuild it from SPEC.md' });
        if (tool === 'rule_applies') return call(tool, { arguments: [{ argument: '4', document_says: 'a number', fits }], conditions: [], applies: true });
        if (tool === 'points_to_check') return call(tool, { points: content.includes('The part:') ? [{ asked: 'Double gives twice the number', requirement: 'It doubles.', example: 'a planned input', expected: '8', calls: 'double' }] : [] });
        if (tool === 'read_result') {
          expect(content).not.toContain('a planned input');
          return call(tool, { correct: 'twice', correct_kind: 'number', found: '', verdict: 'wrong', wrong_part: '"result": 12', missing_part: '', why: 'Not twice.' });
        }
        return plain(...(args as Parameters<typeof chatTurnWithTools>));
      });
      const result = await testIndependently({ session: { id: 'x', model: 'm' } as never, root, request: 'Rebuild it from SPEC.md.', changed: ['double.mjs'], written: new Set(['double.mjs']), projectFiles: ['double.mjs', 'SPEC.md', 'package.json'], terminal });
      expect(result.status).toBe(status);
    }
  }, 30_000);

  it('looks up in the project what a rule depends on, and drops the fault when it does not hold or cannot be shown', async () => {
    await project('x * 3');
    await writeFile(path.join(root, 'SPEC.md'), '# double\nDouble gives twice the number.\n');
    for (const [found, status] of [['yes', 'failed'], ['no', 'unavailable'], ['not_shown', 'unavailable']] as const) {
      answer(true);
      const plain = mocked.getMockImplementation()!;
      let looked = 0;
      mocked.mockImplementation(async (...args: unknown[]) => {
        const tool = (args[2] as ToolSpec[])[0]?.name;
        const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
        if (tool === 'documents_to_follow') return call(tool, { documents: ['SPEC.md'], words: 'Rebuild it from SPEC.md' });
        if (tool === 'rule_applies') return call(tool, { conditions: [{ words: 'a plain number', in_input: 'the kind of 4', met: content.includes('It gave:') ? found : 'not_shown' }], applies: true });
        if (tool === 'points_to_check') return call(tool, { points: content.includes('The part:') ? [{ asked: 'Double gives twice the number', requirement: 'It doubles.', example: '4', expected: '8', calls: 'double' }] : [] });
        if (tool === 'read_result') return call(tool, { correct: 'twice', correct_kind: 'number', found: '', verdict: 'wrong', wrong_part: '"result": 12', missing_part: '', why: 'Not twice.' });
        if (!tool && content.includes('which nobody has looked up')) {
          looked += 1;
          expect(content).toContain('the kind of 4');
        }
        return plain(...(args as Parameters<typeof chatTurnWithTools>));
      });
      const result = await testIndependently({ session: { id: 'x', model: 'm' } as never, root, request: 'Rebuild it from SPEC.md.', changed: ['double.mjs'], written: new Set(['double.mjs']), projectFiles: ['double.mjs', 'SPEC.md', 'package.json'], terminal });
      expect(result.status).toBe(status);
      expect(looked).toBe(found === 'yes' ? 2 : 1);
    }
  }, 30_000);

  it('writes a probe again when it failed before it reached the code', async () => {
    await writeFile(path.join(root, 'package.json'), '{}');
    await mkdir(path.join(root, 'tests'), { recursive: true });
    // Names put on the export one by one are not seen by an ES module import.
    await writeFile(path.join(root, 'double.js'), 'function all() {}\nall.double = (x) => x * 2;\nmodule.exports = all;\n');
    answer(true);
    const plain = mocked.getMockImplementation()!;
    const told: string[] = [];
    mocked.mockImplementation(async (...args: unknown[]) => {
      if ((args[2] as ToolSpec[]).length) return plain(...(args as Parameters<typeof chatTurnWithTools>));
      const said = (args[1] as ChatMessage[]).at(-1)!.content;
      const again = said.includes('before any of the project');
      if (again) told.push(said);
      const load = again ? "import { createRequire } from 'node:module';\nconst mod = createRequire(import.meta.url)('../double.js');" : "const mod = await import('../double.js');";
      return turn({ text: `import { show } from './codoptic-show.mjs';\nimport { it } from 'node:test';\n${load}\nit('probe', async () => { await show(() => ({ result: mod.double(4) })); });`, stopReason: 'end_turn' });
    });
    const result = await testIndependently(input(undefined, { changed: ['double.js'], written: new Set(['double.js']), projectFiles: ['package.json', 'double.js'] }));
    expect(told).toHaveLength(1);
    expect(told[0]).toContain('is not a function');
    expect(result).toMatchObject({ status: 'passed', held: ['P1'], faults: [] });
  }, 30_000);

  it('keeps what it has settled when its time is up, and leaves the rest open', async () => {
    await project('x * 2');
    answer(true);
    const plain = mocked.getMockImplementation()!;
    const timeUp = new AbortController();
    mocked.mockImplementation(async (...args: unknown[]) => {
      const tool = (args[2] as ToolSpec[])[0]?.name;
      if (tool === 'points_to_check') return call(tool, { points: ['4', '5', '6'].map((example) => ({ asked: ASKED, requirement: `It doubles ${example}.`, example, expected: 'twice' })) });
      const content = (args[1] as ChatMessage[]).map((message) => message.content).join('\n');
      // The last point's reader is still at work when the time is up.
      if (tool === 'read_result' && content.includes('It doubles 6.')) {
        await vi.waitFor(() => expect(seen.filter((item) => item.tool === 'read_result')).toHaveLength(2), { timeout: 20_000 });
        timeUp.abort(new Error('time is up'));
        throw timeUp.signal.reason;
      }
      return plain(...(args as Parameters<typeof chatTurnWithTools>));
    });
    expect(await testIndependently(input(undefined, { timeUp: timeUp.signal }))).toMatchObject({ status: 'passed', held: ['P1', 'P2'], open: ['P3'], note: 'There was no time left for every point.' });
    // A stop by the person still ends it.
    const stop = new AbortController();
    stop.abort(new Error('stopped'));
    await expect(testIndependently(input(undefined, { timeUp: timeUp.signal, signal: stop.signal }))).rejects.toThrow();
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

  // 2 January 2027: right code was broken twice to please this check, over spaces the old code cut off on purpose.
  it('drops a fault that the smallest edit for the request would leave as it is', async () => {
    await project('x + 2');
    answer(true);
    words = 'Double a number';
    const unchanged = async <T,>(work: () => Promise<T>) => work();
    const old = 'export function double(x) {\n  return x + 2;\n}\n';
    const at = (before?: () => string | null) => testIndependently(input(undefined, { asBefore: unchanged, before }));
    expect((await at(() => old)).faults).toHaveLength(1);
    expect(seen.find((one) => one.tool === 'after_the_edit')?.content).toContain('return x + 2;');
    same = true;
    expect((await at(() => old)).faults).toHaveLength(0);
    // No answer, or no old code to show: the fault stands.
    same = null;
    expect((await at(() => old)).faults).toHaveLength(1);
    same = true;
    expect((await at(() => null)).faults).toHaveLength(1);
    expect((await at()).faults).toHaveLength(1);
  }, 60_000);

  it('shows the file a probe names first, and nothing when that one does not fit', () => {
    const files: Record<string, string> = { 'src/big.ts': 'b'.repeat(11_990), 'src/slug.ts': 'slug code', 'src/new.ts': '' };
    const before = (file: string) => files[file];
    expect(oldCodeFor("import { slugify } from '../src/slug.ts'", ['src/big.ts', 'src/slug.ts'], before)).toBe('src/slug.ts:\nslug code');
    expect(oldCodeFor("import { x } from '../src/new.ts'", ['src/slug.ts', 'src/new.ts'], before)).toBe('');
    files['src/slug.ts'] = 's'.repeat(13_000);
    expect(oldCodeFor("import { slugify } from '../src/slug.ts'", ['src/big.ts', 'src/slug.ts'], before)).toBe('');
  });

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

  it('puts the original files back only once the others have finished reading', async () => {
    const order: string[] = [];
    let done = () => {};
    const readers = new Promise<void>((resolve) => { done = () => { order.push('read'); resolve(); }; });
    const running = independentRound(context({ 'a.ts': entry('const a = 1;') }), { session: {} as never, prompt: 'p', readers, test: async (input) => {
      await input.asBefore!(async () => void order.push('compared'));
      return failed;
    } });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(order).toEqual([]);
    done();
    await running;
    expect(order).toEqual(['read', 'compared']);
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

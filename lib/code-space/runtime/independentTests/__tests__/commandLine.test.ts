import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatTurnWithTools, type AssistantTurn, type ChatMessage, type ToolSpec } from '@/lib/agent/providers';
import { interfacesFor } from '../publicInterface';
import { commandLinePrograms } from '../programs';
import { probeFile, runProbe, usesProject, withBench, type TestBench } from '../testBench';
import { testIndependently } from '../tester';

vi.mock('@/lib/agent/providers', () => ({ chatTurnWithTools: vi.fn() }));
const mocked = vi.mocked(chatTurnWithTools);
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use' , ...partial });
const call = (name: string, input: Record<string, unknown>) => turn({ toolCalls: [{ id: name, name, input }] });

/** The Python probe runs under pytest, which a machine may not have. */
const havePytest = spawnSync('python3', ['-m', 'pytest', '--version'], { stdio: 'ignore' }).status === 0;

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-cli-'));
  mocked.mockReset();
});
afterEach(() => rm(root, { recursive: true, force: true }));

// The sandbox is off under the test runner, and probes refuse to run without it.
const terminal = {
  run: async (command: { command: string; args: string[]; cwd: string }) => {
    const env = { ...process.env };
    delete env.NODE_TEST_CONTEXT;
    const ran = spawnSync(command.command, command.args, { cwd: command.cwd, encoding: 'utf8', env });
    return { status: ran.status === 0 ? 'passed' : 'failed', output: `${ran.stdout}${ran.stderr}` };
  },
} as never;

const CSV = 'region,amount\nnorth,120\nsouth,80\nnorth,30\n';
/** A project whose command-line program is `program` (its text), with a package whose test script runs node. */
const project = async (program: string, extra: Record<string, string> = {}) => {
  await mkdir(path.join(root, 'bin'), { recursive: true });
  await mkdir(path.join(root, 'tests'), { recursive: true });
  await writeFile(path.join(root, 'package.json'), '{"type":"module","scripts":{"test":"node --test"}}');
  await writeFile(path.join(root, 'bin/report.mjs'), program);
  await writeFile(path.join(root, 'sales.csv'), CSV);
  for (const [file, text] of Object.entries(extra)) await writeFile(path.join(root, file), text);
};
const nodeBench = (): TestBench => ({ kind: 'node', home: '', folder: 'tests', extension: '.test.mjs', flags: [] });
const RIGHT = `#!/usr/bin/env node
import { readFileSync } from 'node:fs';
const file = process.argv.at(-1);
const rows = readFileSync(file, 'utf8').trim().split('\\n').slice(1).map((line) => line.split(','));
const byRegion = {};
for (const [region, amount] of rows) byRegion[region] = (byRegion[region] ?? 0) + Number(amount);
console.log(JSON.stringify({ total: Object.values(byRegion).reduce((a, b) => a + b, 0), byRegion, rows: rows.length }));
`;
/** A probe that calls the program the way the check's author would, and shows what it gave. */
const probe = (args: string) => `import { show, runProgram } from './codoptic-show.mjs';\nimport { it } from 'node:test';\nit('probe', async () => { await show(() => runProgram('bin/report.mjs', ${args})); });\n`;
const PROBE = probe(`['--format', 'json', 'sales.csv']`);

describe('what a command-line program is listed as', () => {
  it('lists the package bin and a changed script that reads its arguments, and names how to run it', async () => {
    await project(RIGHT, { 'package.json': '{"type":"module","bin":{"report":"bin/report.mjs"},"scripts":{"test":"node --test"}}' });
    const programs = await commandLinePrograms({ root, changed: ['bin/report.mjs'], projectFiles: ['package.json', 'bin/report.mjs', 'sales.csv'], request: 'Add --format json to bin/report.mjs.' });
    expect(programs.map((item) => item.path)).toEqual(['bin/report.mjs']);
    const shown = await interfacesFor({ root, changed: ['bin/report.mjs'], projectFiles: ['package.json', 'bin/report.mjs', 'sales.csv'], request: 'Add --format json to bin/report.mjs.' });
    expect(shown).toContain("runProgram('bin/report.mjs'");
    expect(shown).toContain('never import one');
  });

  it('lists a changed Python script that reads its arguments as run_program, and nothing for a plain library', async () => {
    await writeFile(path.join(root, 'tool.py'), 'import sys\nprint(sys.argv[1:])\n');
    expect((await commandLinePrograms({ root, changed: ['tool.py'], projectFiles: ['tool.py'], request: 'Change tool.py.' })).map((item) => item.path)).toEqual(['tool.py']);
    await writeFile(path.join(root, 'double.mjs'), 'export function double(x) { return x * 2; }\n');
    expect(await commandLinePrograms({ root, changed: ['double.mjs'], projectFiles: ['double.mjs'], request: 'Double a number.' })).toEqual([]);
    expect(await interfacesFor({ root, changed: ['double.mjs'], projectFiles: ['double.mjs'], request: 'Double a number.' })).not.toContain('runProgram');
  });
});

describe('a probe that runs a command-line program', () => {
  it('counts as a call into the project, so it is not turned back for calling nothing', () => {
    expect(usesProject(PROBE)).toBe(true);
    expect(usesProject("from codoptic_show import show, run_program\nshow(lambda: run_program('bin/report.py', []))")).toBe(true);
  });

  it('shows what the program printed and its exit code when it is right', async () => {
    await project(RIGHT);
    const bench = nodeBench();
    await withBench(root, bench, async () => {
      const ran = await runProbe(root, bench, 'P1', PROBE, undefined, terminal);
      expect(ran.shown).toBeTruthy();
      expect(JSON.parse(ran.shown!)).toMatchObject({ exitCode: 0, signal: null, timedOut: false, stdout: '{"total":230,"byRegion":{"north":150,"south":80},"rows":3}\n', stderr: '' });
    });
    expect(await readdir(path.join(root, 'tests'))).toEqual([]);
  }, 60_000);

  it('leaves no folder behind that the project did not have, and keeps one it had, even when that is empty', async () => {
    await project(RIGHT);
    await rm(path.join(root, 'tests'), { recursive: true });
    await mkdir(path.join(root, 'kept'));
    const before = (await readdir(root)).sort();
    const bench = nodeBench();
    await withBench(root, bench, async () => void (await runProbe(root, bench, 'P1', PROBE, undefined, terminal)));
    expect((await readdir(root)).sort()).toEqual(before);
    await mkdir(path.join(root, 'tests'));
    await withBench(root, bench, async () => undefined);
    expect(await readdir(path.join(root, 'tests'))).toEqual([]);
  }, 60_000);

  it('shows a wrong printout as printed, and a non-zero exit with its error', async () => {
    await project("const file = process.argv.at(-1);\nconsole.log('Total: 230');\n");
    const bench = nodeBench();
    await withBench(root, bench, async () => {
      expect(JSON.parse((await runProbe(root, bench, 'P1', PROBE, undefined, terminal)).shown!)).toMatchObject({ exitCode: 0, stdout: 'Total: 230\n' });
    });
    await project("console.log('partial');\nconsole.error('bad input');\nprocess.exit(3);\n");
    await withBench(root, bench, async () => {
      expect(JSON.parse((await runProbe(root, bench, 'P1', PROBE, undefined, terminal)).shown!)).toMatchObject({ exitCode: 3, stdout: 'partial\n', stderr: 'bad input\n' });
    });
  }, 60_000);

  it('does not hang on a program that waits for standard input, nor on one that never ends', async () => {
    await project("import { readFileSync } from 'node:fs';\nconst text = readFileSync(0, 'utf8');\nconsole.log(`read ${text.length} characters`);\n");
    const bench = nodeBench();
    await withBench(root, bench, async () => {
      expect(JSON.parse((await runProbe(root, bench, 'P1', PROBE, undefined, terminal)).shown!)).toMatchObject({ exitCode: 0, stdout: 'read 0 characters\n' });
    });
    await project("setInterval(() => {}, 1000);\n");
    await withBench(root, bench, async () => {
      const started = Date.now();
      expect(JSON.parse((await runProbe(root, bench, 'P1', PROBE, undefined, terminal)).shown!)).toMatchObject({ timedOut: true });
      expect(Date.now() - started).toBeLessThan(60_000);
    });
  }, 90_000);

  it('keeps a program that prints a lot to a fixed amount, and says how much was left out', async () => {
    await project("console.log('first ' + 'x'.repeat(1_000_000) + ' last');\n");
    const bench = nodeBench();
    await withBench(root, bench, async () => {
      const shown = JSON.parse((await runProbe(root, bench, 'P1', PROBE, undefined, terminal)).shown!) as { stdout: string };
      expect(shown.stdout.length).toBeLessThan(25_000);
      expect(shown.stdout).toContain('more characters are not shown');
      // A test run prints its newest tests and its counts last: cut at the end, they read as missing.
      expect(shown.stdout).toMatch(/^first x/);
      expect(shown.stdout).toMatch(/x last\s*$/);
      expect(shown.stdout).toContain('What is not seen in this output may be in them.');
    });
  }, 60_000);

  it('runs the program in a copy: the project is untouched, later calls see earlier ones, and what it wrote is shown', async () => {
    await project(`import { existsSync, readFileSync, writeFileSync } from 'node:fs';
const [act, text] = process.argv.slice(2);
const items = existsSync('todo.json') ? JSON.parse(readFileSync('todo.json', 'utf8')) : [];
if (act === 'add') { writeFileSync('todo.json', JSON.stringify([...items, text])); writeFileSync('sales.csv', 'gone'); }
else console.log(items.join(), readFileSync('given/in.txt', 'utf8'));
`);
    const code = `import { show, runProgram } from './codoptic-show.mjs';\nimport { it } from 'node:test';\nit('probe', async () => {\n  await show(() => runProgram('bin/report.mjs', ['add', 'milk']));\n  await show(() => runProgram('bin/report.mjs', ['list'], { files: { 'given/in.txt': 'GIVEN' } }));\n});\n`;
    const bench = nodeBench();
    const left = async () => (await readdir(await realpath(tmpdir()))).filter((name) => name.startsWith('codoptic-program-'));
    const before = await left();
    await withBench(root, bench, async () => {
      const { shown, output } = await runProbe(root, bench, 'P1', code, undefined, terminal);
      const flat = shown!.replace(/\n\s*/g, '');
      expect(flat, output).toContain(String.raw`"filesWritten": {"sales.csv": "gone","todo.json": "[\"milk\"]"}`);
      expect(flat).toContain(String.raw`"stdout": "milk GIVEN\n","stderr": "","filesWritten": {}`);
      const outside = await runProbe(root, bench, 'P2', probe(`[], { files: { '../out.txt': 'x' } }`), undefined, terminal);
      expect(outside.shown).toContain('must lie inside the project');
    });
    expect((await readdir(root)).sort()).toEqual(['bin', 'package.json', 'sales.csv', 'tests']);
    expect(await readFile(path.join(root, 'sales.csv'), 'utf8')).toBe(CSV);
    expect(await left()).toEqual(before);
  }, 60_000);

  it.skipIf(!havePytest)('runs a Python script and shows its exit code', async () => {
    await project(RIGHT);
    await writeFile(path.join(root, 'bin/report.py'), 'import sys\nprint("args", sys.argv[1:], open("made/a.txt").read())\nopen("wrote.txt", "w").write("W")\n');
    const bench: TestBench = { kind: 'pytest', home: '', folder: 'tests', extension: '.py', python: { command: 'python3', args: ['-m', 'pytest'] } };
    const code = "from codoptic_show import show, run_program\n\ndef test_probe():\n    show(lambda: run_program('bin/report.py', ['sales.csv'], files={'made/a.txt': 'A'}))\n";
    await writeFile(path.join(root, 'tests/test_probe_placeholder.py'), '');
    await withBench(root, bench, async () => {
      const ran = await runProbe(root, bench, 'P1', code, undefined, terminal);
      expect(ran.shown, ran.output).toBeTruthy();
      expect(JSON.parse(ran.shown!)).toMatchObject({ exitCode: 0, stdout: "args ['sales.csv'] A\n", filesWritten: { 'wrote.txt': 'W' } });
    });
    expect(await readdir(path.join(root, 'tests'))).toEqual(['test_probe_placeholder.py']);
    expect(probeFile(bench, 'P1')).toBe('tests/test_codoptic_independent_P1.py');
  }, 90_000);
});

describe('the independent check of a command-line program', () => {
  const session = { session: { id: 'openai', model: 'm', apiKey: '' } as never };
  const REQUEST = 'Add a `--format json` option to bin/report.mjs. With it, the command prints a single JSON object: {"total": <number>}.';
  /** Scripted: the list has one point, the probe is PROBE, and the reader says right only when the printout is the JSON object. */
  const scripted = () => {
    mocked.mockImplementation(async (...args: unknown[]) => {
      const messages = args[1] as ChatMessage[];
      const content = messages.map((message) => message.content).join('\n');
      const tools = args[2] as ToolSpec[];
      const name = tools[0]?.name;
      if (!name) return turn({ text: PROBE, stopReason: 'end_turn' });
      if (name === 'points_to_check') return call(name, { points: [{ asked: 'the command prints a single JSON object', requirement: 'With --format json the command prints one JSON object.', example: 'node bin/report.mjs --format json sales.csv', expected: 'one JSON object with total 230', about: 'what the code does' }] });
      if (name === 'where_demands_are') return call(name, { in_comments: false, words: '' });
      if (name === 'documents_to_follow') return call(name, { documents: [], words: '' });
      if (name === 'read_result') {
        const right = /"exitCode": 0/.test(content) && /\{\\?"total\\?":230/.test(content);
        const printed = /Total: 230/.test(content) ? 'Total: 230' : '';
        const failed = /"exitCode": (\d+)/.exec(content);
        const wrongPart = failed && failed[1] !== '0' ? `"exitCode": ${failed[1]}` : printed;
        return call(name, { correct: 'a single JSON object whose total is 230', correct_kind: 'string', found: '', verdict: right ? 'right' : wrongPart ? 'wrong' : 'cannot_tell', wrong_part: wrongPart, missing_part: '', why: 'The output is not the JSON object the request asks for.', taken_back: false });
      }
      return call(name, { working: '', input_valid: true, evidence_exact: true, claim_holds: true, why: '' });
    });
  };
  const run = () => testIndependently({ ...session, root, request: REQUEST, changed: ['bin/report.mjs'], written: new Set(['bin/report.mjs']), projectFiles: ['package.json', 'bin/report.mjs', 'sales.csv'], terminal } as never);

  it('holds a right program', async () => {
    await project(RIGHT);
    scripted();
    expect(await run()).toMatchObject({ status: 'passed', held: ['P1'], faults: [], open: [] });
    expect(await readdir(path.join(root, 'tests'))).toEqual([]);
  }, 90_000);

  it('tells the probe writer to run a listed program and never to import it', async () => {
    await project(RIGHT);
    scripted();
    await run();
    const writers = mocked.mock.calls.filter((args) => ((args[2] as ToolSpec[]) ?? []).length === 0);
    expect(writers.length).toBeGreaterThan(0);
    for (const args of writers) {
      const system = (args[1] as ChatMessage[])[0]!.content;
      expect(system).toContain('never imported');
      expect(system).toContain('runProgram');
    }
  }, 90_000);

  it('reports a wrong program as a fault, with what it printed', async () => {
    await project("console.log('Total: 230');\n");
    scripted();
    expect(await run()).toMatchObject({ status: 'failed', faults: [{ point: { id: 'P1' }, evidence: 'The output has: Total: 230' }] });
  }, 90_000);

  it('reports a program that exits with an error as a fault', async () => {
    await project("console.error('usage: report <file>');\nprocess.exit(2);\n");
    scripted();
    expect(await run()).toMatchObject({ status: 'failed', faults: [{ point: { id: 'P1' } }] });
  }, 90_000);
});

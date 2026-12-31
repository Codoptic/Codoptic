import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isTestPath } from '../completionEvidence';
import type { TerminalCommand } from '../terminalPolicy';
import { TerminalRunner } from '../terminalRunner';

/**
 * Runs a probe the way the project runs its own tests, so its settings, aliases and TypeScript work. A probe builds one input, calls
 * the code and hands the result to `show`, which writes it to a file: nothing is read from the runner's prose.
 */

export type BenchKind = 'vitest' | 'jest' | 'node' | 'pytest';

export interface TestBench {
  kind: BenchKind;
  /** The package the tests belong to, from the project root. '' is the root itself. */
  home: string;
  /** Where a new test file goes, from the project root: beside the project's own tests, so its settings and aliases apply. */
  folder: string;
  extension: string;
  /** Python's own command, such as a project's .venv. */
  python?: { command: string; args: string[] };
  /** What the project's own test script gives node before the files: a loader for TypeScript, a set-up file. */
  flags?: string[];
  /** An older test of the project, for its style and imports. Never one this run wrote. */
  sample?: { path: string; text: string };
}

export interface ProbeRun {
  /** What the code gave back, or the error it threw. Null when the probe itself could not run: that says nothing about the code. */
  shown: string | null;
  output: string;
}

const NAME = 'codoptic-independent';
const TEST_LIMIT_MS = 120_000;
const SAMPLE_CHARS = 7_000;
const SHOWN_CHARS = 200_000;

const inside = (home: string, file: string) => !home || file.startsWith(`${home}/`);

export async function findBench(root: string, input: { projectFiles: string[]; changed: string[]; written: ReadonlySet<string>; validation?: TerminalCommand[] }): Promise<TestBench | null> {
  const { projectFiles, changed, written } = input;
  const older = projectFiles.filter((file) => isTestPath(file) && !written.has(file) && !file.startsWith('.agent/'));
  const source = changed.filter((file) => !isTestPath(file));
  const near = (files: string[]) => [...files].sort((a, b) => shared(b, source[0] ?? '') - shared(a, source[0] ?? '') || a.length - b.length);
  const sampleOf = async (files: string[]) => {
    for (const file of near(files).slice(0, 12)) {
      const text = await readFile(path.join(root, file), 'utf8').catch(() => '');
      if (text.length > 200 && text.length <= SAMPLE_CHARS) return { path: file, text };
    }
    return undefined;
  };
  if (source.some((file) => file.endsWith('.py'))) {
    const tests = older.filter((file) => file.endsWith('.py'));
    const command = input.validation?.find((item) => item.kind === 'test' && [item.command, ...item.args].some((word) => /pytest/.test(word)));
    if (!command) return null;
    const at = command.args.findIndex((word) => /pytest/.test(word));
    const sample = await sampleOf(tests);
    return { kind: 'pytest', home: '', folder: folderOf(sample?.path ?? tests[0], 'tests'), extension: '.py', python: { command: command.command, args: command.args.slice(0, at + 1) }, sample };
  }
  const script = source.find((file) => /\.[cm]?[jt]sx?$/.test(file));
  if (!script) return null;
  let home = path.posix.dirname(script);
  while (home !== '.' && !projectFiles.includes(`${home}/package.json`)) home = path.posix.dirname(home);
  if (home === '.') home = '';
  const manifest = JSON.parse(await readFile(path.join(root, home, 'package.json'), 'utf8').catch(() => '{}')) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; type?: string };
  const has = (name: string) => Boolean(manifest.dependencies?.[name] ?? manifest.devDependencies?.[name]);
  const kind: BenchKind = has('vitest') ? 'vitest' : has('jest') ? 'jest' : 'node';
  const tests = older.filter((file) => inside(home, file) && /\.[cm]?[jt]sx?$/.test(file));
  const sample = await sampleOf(tests);
  const typed = /\.[cm]?tsx?$/.test(sample?.path ?? script);
  // Node runs TypeScript itself only for plain syntax; a project that tests with node:test and .ts files shows how in its sample.
  const extension = kind === 'node' ? (sample ? path.posix.basename(sample.path).replace(/^[^.]*/, '') : '.test.mjs') : `.test.${typed ? 'ts' : 'js'}`;
  const flags = kind === 'node' ? nodeTestFlags(manifest.scripts) : [];
  return { kind, home, folder: folderOf(sample?.path ?? tests[0], path.posix.join(home || '.', 'tests')), extension, ...(flags.length ? { flags } : {}), sample };
}

/** Flags of node that take the next word as their value. */
const WITH_VALUE = new Set(['-r', '--require', '--import', '--loader', '--experimental-loader', '-C', '--conditions']);

/**
 * How the project's own script starts node for its tests. Without these every probe that used the project's import paths failed to load,
 * three times over, and 4 of 24 points were settled in 193 seconds.
 */
export function nodeTestFlags(scripts: Record<string, string> = {}): string[] {
  const lines = [scripts.test, ...Object.entries(scripts).filter(([name]) => name !== 'test' && /test/.test(name)).map(([, line]) => line)];
  for (const line of lines) {
    const words = (line ?? '').trim().split(/\s+/);
    const at = words.findIndex((word) => word === 'node' || word === 'tsx');
    if (at < 0 || !words.slice(at).includes('--test')) continue;
    const flags = words[at] === 'tsx' ? ['--import', 'tsx'] : [];
    for (let index = at + 1; index < words.length && words[index]!.startsWith('-'); index += 1) {
      const word = words[index]!;
      if (WITH_VALUE.has(word)) flags.push(word, words[(index += 1)] ?? '');
      else if (!/^--(?:test|watch|experimental-test)/.test(word)) flags.push(word);
    }
    return flags.filter(Boolean);
  }
  return [];
}

const folderOf = (file: string | undefined, otherwise: string) => (file ? path.posix.dirname(file) : otherwise);
const shared = (a: string, b: string) => {
  const other = new Set(b.split(/[/._-]/));
  return a.split(/[/._-]/).filter((part) => part && other.has(part)).length;
};

export const probeFile = (bench: TestBench, id: string) => path.posix.join(bench.folder, bench.kind === 'pytest' ? `test_${NAME.replace('-', '_')}_${id}.py` : `${NAME}-${id}${bench.extension}`);
const helperFile = (bench: TestBench) => path.posix.join(bench.folder, bench.kind === 'pytest' ? 'codoptic_show.py' : `codoptic-show.${/\.tsx?$/.test(bench.extension) ? 'ts' : 'mjs'}`);
/** How a probe imports `show`, as written in its first line. */
export const showImport = (bench: TestBench) => (bench.kind === 'pytest' ? 'from codoptic_show import show, run_program' : `import { show, runProgram } from './${/\.tsx?$/.test(bench.extension) && bench.kind !== 'node' ? 'codoptic-show' : path.posix.basename(helperFile(bench))}';`);

// An error from the code under test is a result like any other. One in the probe itself fails before show is called.
// Every call shown is kept, under the call as it was written. Only the last one was: a probe of 6.74 and 6.76 left "7", which was
// read as the answer for 6.74, and a rebuild that was right was sent back for it (28 Dec 2026).
const SHOW_SCRIPT = `import { writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
const text = (value) => typeof value === 'string' ? value : value instanceof Uint8Array ? 'bytes: ' + Array.from(value).join(' ') : JSON.stringify(value, (_key, item) => item instanceof Map ? { map: [...item] } : item instanceof Set ? { set: [...item] } : typeof item === 'bigint' ? String(item) + 'n' : typeof item === 'number' && !Number.isFinite(item) ? String(item) : item === undefined ? 'undefined' : item, 1) ?? String(value);
// A command-line program is run, never imported: it reads its arguments and may exit. Its exit code and output are shown.
const PROGRAM_LIMIT_MS = 10000;
const PROGRAM_CHARS = 20000;
function collected() {
  let text = '';
  let dropped = 0;
  return {
    add(chunk) {
      const piece = String(chunk);
      const room = Math.max(0, PROGRAM_CHARS - text.length);
      text += piece.slice(0, room);
      dropped += piece.length - Math.min(piece.length, room);
    },
    text() { return dropped ? text + '\\n[' + dropped + ' more characters are not shown]' : text; },
  };
}
export function runProgram(program, args = [], input = '') {
  const root = process.env.CODOPTIC_PROGRAM_ROOT || process.cwd();
  const file = path.resolve(root, String(program));
  const command = file.endsWith('.py') ? (process.env.CODOPTIC_PYTHON || 'python3') : process.execPath;
  const words = (Array.isArray(args) ? args : []).map(String);
  return new Promise((resolve) => {
    const out = collected();
    const err = collected();
    let timedOut = false;
    let done = false;
    let timer;
    const finish = (exitCode, signal) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve({ exitCode, signal, timedOut, stdout: out.text(), stderr: err.text() });
    };
    const child = spawn(command, [file, ...words], { cwd: root, env: process.env, stdio: ['pipe', 'pipe', 'pipe'] });
    timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); finish(null, 'SIGKILL'); }, PROGRAM_LIMIT_MS);
    child.stdout.on('data', (chunk) => out.add(chunk));
    child.stderr.on('data', (chunk) => err.add(chunk));
    // Standard input is closed at once: a program that waits for it reads the end, and does not hang.
    child.stdin.on('error', () => {});
    child.stdin.end(String(input));
    child.on('error', (error) => { err.add(String(error.message)); finish(null, null); });
    child.on('close', (exitCode, signal) => finish(exitCode, signal));
  });
}
const results = [];
// How the call was written, without what a test runner makes of an imported name.
const called = (run) => String(run).replace(/\\(0,\\s*([\\w$.]+)\\)/g, '$1').replace(/__vi_\\w+__\\./g, '').replace(/^\\s*(?:async\\s*)?\\(\\)\\s*=>\\s*/, '').replace(/\\s+/g, ' ').slice(0, 300);
export async function show(run) {
  const at = results.push(null) - 1;
  let out;
  try { out = text(await run()); } catch (error) { out = 'It threw an error: ' + (error && error.stack ? String(error.stack).split('\\n').slice(0, 4).join('\\n') : String(error)); }
  results[at] = { call: called(run), out };
  const all = results.filter(Boolean);
  writeFileSync(process.env.CODOPTIC_SHOW_FILE, all.length === 1 ? out : all.map((item, index) => 'Call ' + (index + 1) + ': ' + item.call + '\\n' + item.out).join('\\n\\n'));
}
`;
const SHOW_PYTHON = `import inspect, json, os, traceback
results = []
def called(run):
    try:
        return ' '.join(inspect.getsource(run).split())[:300]
    except Exception:
        return 'as written in the probe'
def show(run):
    try:
        value = run()
        out = value if isinstance(value, str) else json.dumps(value, default=repr, indent=1)
    except Exception:
        out = 'It threw an error: ' + traceback.format_exc()[-1500:]
    results.append((called(run), out))
    with open(os.environ['CODOPTIC_SHOW_FILE'], 'w') as file:
        file.write(out if len(results) == 1 else '\\n\\n'.join(f'Call {at + 1}: {call}\\n{given}' for at, (call, given) in enumerate(results)))
# A command-line program is run, never imported: it reads its arguments and may exit. Its exit code and output are shown.
import subprocess
import sys
PROGRAM_CHARS = 20000
PROGRAM_SECONDS = 10
def _clip(text):
    if isinstance(text, bytes):
        text = text.decode('utf-8', 'replace')
    text = text or ''
    if len(text) <= PROGRAM_CHARS:
        return text
    return text[:PROGRAM_CHARS] + '\\n[' + str(len(text) - PROGRAM_CHARS) + ' more characters are not shown]'
def run_program(program, args=(), input_text=''):
    root = os.environ.get('CODOPTIC_PROGRAM_ROOT') or os.getcwd()
    file = os.path.join(root, program)
    command = [sys.executable if file.endswith('.py') else 'node', file] + [str(item) for item in args]
    try:
        done = subprocess.run(command, input=input_text, capture_output=True, text=True, cwd=root, timeout=PROGRAM_SECONDS)
        return {'exitCode': done.returncode, 'signal': None, 'timedOut': False, 'stdout': _clip(done.stdout), 'stderr': _clip(done.stderr)}
    except subprocess.TimeoutExpired as late:
        return {'exitCode': None, 'signal': None, 'timedOut': True, 'stdout': _clip(late.stdout), 'stderr': _clip(late.stderr)}
`;

/** Puts the helper beside the tests for as long as `work` takes, and removes it and anything a probe left. */
export async function withBench<T>(root: string, bench: TestBench, work: () => Promise<T>): Promise<T> {
  const helper = path.join(root, helperFile(bench));
  await mkdir(path.dirname(helper), { recursive: true });
  await writeFile(helper, bench.kind === 'pytest' ? SHOW_PYTHON : helper.endsWith('.ts') ? `// @ts-nocheck\n${SHOW_SCRIPT}` : SHOW_SCRIPT);
  try {
    return await work();
  } finally {
    await rm(helper, { force: true });
  }
}

export async function runProbe(root: string, bench: TestBench, id: string, code: string, signal?: AbortSignal, terminal: Pick<TerminalRunner, 'run'> = new TerminalRunner()): Promise<ProbeRun> {
  const file = probeFile(bench, id);
  const full = path.join(root, file);
  const shownAt = path.join(root, '.agent', 'tests', `${NAME}-${id}-${process.pid}.txt`);
  await mkdir(path.dirname(shownAt), { recursive: true });
  const local = path.posix.relative(bench.home || '.', file);
  const commands: Record<BenchKind, { command: string; args: string[] }> = {
    vitest: { command: 'npx', args: ['--no-install', 'vitest', 'run', local] },
    jest: { command: 'npx', args: ['--no-install', 'jest', '--runTestsByPath', local] },
    node: { command: 'node', args: [...(bench.flags ?? []), '--test', local] },
    pytest: { command: bench.python?.command ?? 'python3', args: [...(bench.python?.args ?? ['-m', 'pytest']), local, '-q', '-p', 'no:cacheprovider'] },
  };
  try {
    await writeFile(full, code);
    const { command, args } = commands[bench.kind];
    const ran = await terminal.run({ kind: 'test', command: 'env', args: [`CODOPTIC_SHOW_FILE=${shownAt}`, `CODOPTIC_PROGRAM_ROOT=${path.resolve(root)}`, command, ...args], cwd: path.join(root, bench.home), timeoutMs: TEST_LIMIT_MS, reason: 'Independent check of the request' } as TerminalCommand, root, signal, { sandbox: true, offline: true });
    const shown = await readFile(shownAt, 'utf8').then((text) => text.slice(0, SHOWN_CHARS), () => null);
    return { shown, output: ran.output.slice(-3_000) };
  } finally {
    await rm(full, { force: true });
    await rm(shownAt, { force: true });
  }
}

/**
 * A probe with what can be put right without asking for it again (28 Dec 2026: 39 of 43 first probes of one project did not load, for the
 * first of these, and 12 of 47 of another came back for the second):
 * - `require` in a file that has imports, where it has to be made;
 * - `as any`, taken out: the type checker then says whether the call is a real one.
 */
export function mended(bench: TestBench, code: string): string {
  if (bench.kind === 'pytest') return code;
  let text = code.replace(/\s+as any\b(?!\[)/g, '');
  const uses = /(?<![\w$.])require\s*\(/.test(text);
  const made = /\b(?:const|let|var)\s+require\b|\bfunction\s+require\b/.test(text);
  if (bench.kind !== 'jest' && uses && !made) text = `import { createRequire as codopticRequire } from 'node:module';\nconst require = codopticRequire(import.meta.url);\n${text}`;
  return text;
}

/** Ways to tell the type checker to look away, which is how a probe hides a call that nobody could make. */
const LOOKS_AWAY = /\bas (?:any|never|unknown)\b|:\s*any\b(?:\[\])?\s*(?==)|<any>|@ts-(?:ignore|expect-error|nocheck)/;
let checking: Promise<unknown>[] = [];
const CHECKS_AT_ONCE = 4;

/**
 * What the project's own type checker says about a probe: a call without a required field, or a function that makes a stream used as
 * one. Such a probe throws whatever the code is like. Live: 7 of 12 faults in a rebuild gave the same result on the original, 6 of
 * them from calls like these. '' is sound, null is not known (no types, or no checker in the project).
 */
export async function misuseIn(root: string, bench: TestBench, id: string, code: string, signal?: AbortSignal, terminal: Pick<TerminalRunner, 'run'> = new TerminalRunner()): Promise<string | null> {
  if (!/\.[cm]?tsx?$/.test(bench.extension)) return null;
  const home = path.join(root, bench.home);
  const there = (file: string) => access(file).then(() => true, () => false);
  const tsc = (await Promise.all([home, root].map(async (folder) => ((await there(path.join(folder, 'node_modules/typescript/bin/tsc'))) ? path.join(folder, 'node_modules/typescript/bin/tsc') : null)))).find(Boolean);
  if (!tsc || !(await there(path.join(home, 'tsconfig.json')))) return null;
  // Named apart from the probe that runs, which may be on disk at the same time.
  const file = path.join(root, bench.folder, `${NAME}-types-${id}${bench.extension}`);
  const config = path.join(home, `${NAME}-types-${id}.json`);
  while (checking.length >= CHECKS_AT_ONCE) await Promise.race(checking);
  const work = (async () => {
    try {
      await writeFile(file, code);
      await writeFile(config, JSON.stringify({ extends: './tsconfig.json', files: [file], include: ['*.d.ts'], compilerOptions: { noEmit: true, incremental: false, composite: false, skipLibCheck: true, noUnusedLocals: false, noUnusedParameters: false, noImplicitAny: false, allowImportingTsExtensions: true } }));
      const ran = await terminal.run({ kind: 'test', command: 'node', args: [tsc, '-p', config, '--pretty', 'false'], cwd: home, timeoutMs: 60_000, reason: 'Independent check of the request' } as TerminalCommand, root, signal, { sandbox: true, offline: true });
      // Errors in other files are the project's own. No error listed and no clean exit: the checker did not run.
      if (ran.status !== 'passed' && !ran.output.includes('error TS')) return null;
      // The lines under an error say why, such as which field is missing.
      const errors = ran.output.split(/\n(?!\s)/).filter((item) => item.includes(path.basename(file)) && item.includes(': error TS') && !item.includes('codoptic-show'));
      return errors.slice(0, 8).map((item) => item.slice(item.indexOf('(')).slice(0, 600)).join('\n');
    } finally {
      await rm(file, { force: true });
      await rm(config, { force: true });
    }
  })();
  const slot = work.catch(() => undefined);
  checking.push(slot);
  void slot.then(() => { checking = checking.filter((item) => item !== slot); });
  const errors = await work;
  if (errors === null) return null;
  const cast = LOOKS_AWAY.exec(code)?.[0];
  return [errors, cast ? `The file uses \`${cast}\`, which hides whether the call is a real one.` : ''].filter(Boolean).join('\n');
}

/**
 * Whether a probe uses anything beside its own helpers. Live: one showed the input it had built and called nothing, and what came out
 * was read as a function that gives its input back. Read from its imports alone, so a probe is turned back only when none of them is used.
 */
export function usesProject(code: string): boolean {
  // A command-line program of the project is run by the probe, which is a call into the project as much as an import is.
  if (/(?<![\w$])run_?[Pp]rogram\s*\(/.test(code)) return true;
  const own = /codoptic[-_]show|^(?:vitest|@jest\/globals|pytest|unittest|assert)$|^node:/;
  const imports = [
    ...code.matchAll(/^\s*import\s+([^;'"]*?)\s*from\s*['"]([^'"]+)['"]/gm),
    ...code.matchAll(/(?:const|let|var)\s+([^=;]+?)\s*=\s*(?:await\s+import|\w*require|createRequire\([^)]*\))\s*\(\s*['"]([^'"]+)['"]/g),
    ...[...code.matchAll(/^\s*from\s+([\w.]+)\s+import\s+([^#\n]+)/gm)].map((found) => [found[0], found[2]!, found[1]!]),
  ].map((found) => ({ names: found[1]!, from: found[2]! })).filter((item) => !own.test(item.from));
  // Loaded in some other way: nothing is known about it.
  if (!imports.length) return [...code.matchAll(/(?:import|require)\s*\(\s*['"`]([^'"`]+)|^\s*import\s+([\w.]+)/gm)].some((found) => !own.test(found[1] ?? found[2] ?? ''));
  return imports.some(({ names }) => names.replace(/\btype\b/g, '').split(/[\s,{}()*]+|\bas\b/).some((name) => /^[A-Za-z_$][\w$]*$/.test(name) && (code.match(new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')) ?? []).length > 1));
}

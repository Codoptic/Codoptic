import { removeEmptyFolders } from '../agentScratch';
import { access, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CHECK_PROBE_MARK } from '../commitSafety';
import { isTestPath } from '../completionEvidence';
import type { TerminalCommand } from '../terminalPolicy';
import { TerminalRunner } from '../terminalRunner';
import { hasTool } from '../validationRunner';
import { PORTS_SCRIPT, socketFolder } from './ports';

/**
 * Runs a probe the way the project runs its own tests, so its settings, aliases and TypeScript work. A probe builds one input, calls
 * the code and hands the result to `show`, which writes it to a file: nothing is read from the runner's prose.
 */

export type BenchKind = 'vitest' | 'jest' | 'node' | 'pytest' | 'go';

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
  /** Go only: the package the probe joins, which is the package the code is in. */
  package?: string;
}

export interface ProbeRun {
  /** What the code gave back, or the error it threw. Null when the probe itself could not run: that says nothing about the code. */
  shown: string | null;
  output: string;
  /** Set when nothing can run here at all (a dependency is not downloaded, or the package's own tests do not build): the check says so by name. */
  unrunnable?: string;
}

/** The first line of every file a Go check writes into the person's package. Only files that start with it are ever removed. */
export const GO_MARK = `${CHECK_PROBE_MARK}: written by Codoptic for one check and removed after it. Safe to delete.`;

const NAME = 'codoptic-independent';
const TEST_LIMIT_MS = 120_000;
const SAMPLE_CHARS = 7_000;
const SHOWN_CHARS = 200_000;

const inside = (home: string, file: string) => !home || file.startsWith(`${home}/`);

/**
 * Folders of what tests read, not of tests. A built page copied into tests/fixtures/<name>/assets was taken for the project's tests: the probes
 * were written there, four folders down, and 25 of 51 could not load the code they were to call (3 January 2027).
 */
const MATERIAL = /(?:^|\/)(?:__)?(?:fixtures?|testdata|test-data|mocks?|snapshots?|cassettes)(?:__)?\//i;

export async function findBench(root: string, input: { projectFiles: string[]; changed: string[]; written: ReadonlySet<string>; validation?: TerminalCommand[] }): Promise<TestBench | null> {
  const { projectFiles, changed, written } = input;
  const older = projectFiles.filter((file) => isTestPath(file) && !written.has(file) && !file.startsWith('.agent/') && !MATERIAL.test(file));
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
  if (!script) return goBench(root, source);
  let home = path.posix.dirname(script);
  while (home !== '.' && !projectFiles.includes(`${home}/package.json`)) home = path.posix.dirname(home);
  if (home === '.') home = '';
  const manifest = (await readFile(path.join(root, home, 'package.json'), 'utf8').then((text) => JSON.parse(text) ?? {}).catch(() => ({}))) as { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string>; type?: string };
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

/**
 * A Go probe joins the package of the changed code, as a test in it. Null when the code is in no module, or when the go tool is not
 * installed here, so the check says it is not checked rather than failing every probe.
 */
async function goBench(root: string, source: string[]): Promise<TestBench | null> {
  const goFile = source.find((file) => file.endsWith('.go') && !file.endsWith('_test.go'));
  if (!goFile || !hasTool('go')) return null;
  // go.mod is not in the project's file list (only source files are), so the folders are looked at directly.
  const has = (folder: string) => access(path.join(root, folder, 'go.mod')).then(() => true, () => false);
  let home = path.posix.dirname(goFile);
  while (home !== '.' && !(await has(home))) home = path.posix.dirname(home);
  if (home === '.') {
    if (!(await has(''))) return null;
    home = '';
  }
  const text = await readFile(path.join(root, goFile), 'utf8').catch(() => '');
  const name = /^package\s+(\w+)/m.exec(text)?.[1];
  if (!name) return null;
  const folder = path.posix.dirname(goFile);
  await removeStaleGoFiles(root, folder);
  return { kind: 'go', home, folder, extension: '_test.go', package: name };
}

/**
 * Files a Go check left behind (a crash or a stop): only those that start with the marker line are removed, and never a file of the
 * person's own. Run when a check starts, before anything is written.
 */
export async function removeStaleGoFiles(root: string, folder: string): Promise<void> {
  const dir = path.join(root, folder);
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const name of names) {
    if (!name.endsWith('_test.go')) continue;
    if (name !== 'codoptic_show_test.go' && !/^codoptic_independent_.*_test\.go$/.test(name)) continue;
    const head = await readFile(path.join(dir, name), 'utf8').then((text) => text.split('\n')[0], () => '');
    if (head === GO_MARK) await rm(path.join(dir, name), { force: true });
  }
}

/** Whether a Go program is a run of the probe's own package that the module cache cannot serve: the project's own dependencies are not downloaded. */
export const GO_NOT_DOWNLOADED = /module lookup disabled|no required module provided|cannot find module providing package|missing go\.sum entry/;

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

/** A Go probe's test name: every probe is run by the prefix, so the name only has to start with it. */
export const GO_PROBE_PREFIX = 'TestCodopticIndependent';
export const probeFile = (bench: TestBench, id: string) => path.posix.join(bench.folder, bench.kind === 'go' ? `codoptic_independent_${id.replace(/\W/g, '_')}_test.go` : bench.kind === 'pytest' ? `test_${NAME.replace('-', '_')}_${id}.py` : `${NAME}-${id}${bench.extension}`);
const helperFile = (bench: TestBench) => path.posix.join(bench.folder, bench.kind === 'go' ? 'codoptic_show_test.go' : bench.kind === 'pytest' ? 'codoptic_show.py' : `codoptic-show.${/\.tsx?$/.test(bench.extension) ? 'ts' : 'mjs'}`);

/** The helper for a Go package: `show` writes what it is given to the file the runner names, as the other helpers do. */
const goShow = (pkg: string) => `${GO_MARK}
package ${pkg}

import (
	"encoding/json"
	"fmt"
	"os"
	"strings"
)

var codopticShown []string

func codopticShow(run func() any) {
	out := ""
	func() {
		defer func() {
			if r := recover(); r != nil {
				out = fmt.Sprintf("It threw an error: %v", r)
			}
		}()
		value := run()
		if text, ok := value.(string); ok {
			out = text
			return
		}
		if data, err := json.MarshalIndent(value, "", " "); err == nil {
			out = string(data)
		} else {
			out = fmt.Sprint(value)
		}
	}()
	codopticShown = append(codopticShown, out)
	text := out
	if len(codopticShown) > 1 {
		parts := make([]string, 0, len(codopticShown))
		for index, item := range codopticShown {
			parts = append(parts, fmt.Sprintf("Call %d:\\n%s", index+1, item))
		}
		text = strings.Join(parts, "\\n\\n")
	}
	_ = os.WriteFile(os.Getenv("CODOPTIC_SHOW_FILE"), []byte(text), 0o644)
}
`;
/** How a probe imports `show`, as written in its first line. */
export const showImport = (bench: TestBench) => (bench.kind === 'go' ? '' : bench.kind === 'pytest' ? 'from codoptic_show import show, run_program' : `import { show, runProgram } from './${/\.tsx?$/.test(bench.extension) && bench.kind !== 'node' ? 'codoptic-show' : path.posix.basename(helperFile(bench))}';`);

// An error from the code under test is a result like any other. One in the probe itself fails before show is called.
// Every call shown is kept, under the call as it was written. Only the last one was: a probe of 6.74 and 6.76 left "7", which was
// read as the answer for 6.74, and a rebuild that was right was sent back for it (28 Dec 2026).
// JSON leaves a function out, so a probe that showed the exports of a module gave {} and they were called missing (2 January 2027).
/** Said where output was shortened. Without the second sentence, what was left out read as missing from the work. */
const NOT_SHOWN = 'more characters are not shown here. What is not seen in this output may be in them.';
/** The start and the end of a long output, with what was left out between them counted. */
export const bothEnds = (text: string, most: number): string => (text.length <= most ? text : `${text.slice(0, most * 0.4)}\n[${text.length - most} ${NOT_SHOWN}]\n${text.slice(text.length - most * 0.6)}`);

const SHOW_SCRIPT = `${PORTS_SCRIPT}import { constants, cpSync, mkdirSync, readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import * as path from 'node:path';
const text = (value) => typeof value === 'string' ? value : value instanceof Uint8Array ? 'bytes: ' + Array.from(value).join(' ') : JSON.stringify(value, (_key, item) => item instanceof Map ? { map: [...item] } : item instanceof Set ? { set: [...item] } : typeof item === 'bigint' ? String(item) + 'n' : typeof item === 'number' && !Number.isFinite(item) ? String(item) : item === undefined ? 'undefined' : typeof item === 'function' ? '[function ' + (item.name || 'without a name') + ']' : item, 1) ?? String(value);
// A command-line program is run, never imported: it reads its arguments and may exit. It runs in a copy of the project that is thrown
// away, since it may write, change or delete files where it stands. Every call of one probe uses the same copy: "add", then "list".
const PROGRAM_LIMIT_MS = 20000;
const PROGRAM_CHARS = 20000;
const MOST_FILES = 20000;
// Both ends are kept: a test run prints the newest tests and the counts last. Two hundred older tests filled the first part, and the new ones were called missing.
const cut = (text, most) => text.length > most ? text.slice(0, most * 0.4) + '\\n[' + (text.length - most) + ' ${NOT_SHOWN}]\\n' + text.slice(text.length - most * 0.6) : text;
const LEFT_BEHIND = new Set(['.git', '.agent', '.next', '.venv', 'venv', '__pycache__']);
let copy;
function projectCopy() {
  if (copy) return copy;
  const from = process.env.CODOPTIC_PROGRAM_ROOT;
  const to = process.env.CODOPTIC_PROGRAM_COPY;
  let files = 0;
  cpSync(from, to, { recursive: true, preserveTimestamps: true, mode: constants.COPYFILE_FICLONE, filter: (source, target) => {
    const name = path.basename(source);
    if (source !== from && LEFT_BEHIND.has(name)) return false;
    if (name === 'node_modules') { symlinkSync(source, target); return false; }
    files += 1;
    if (files > MOST_FILES) throw new Error('The project is too large to run its program in a copy.');
    return true;
  } });
  copy = to;
  return copy;
}
function written(root, since) {
  const found = {};
  const look = (folder) => {
    for (const item of readdirSync(folder, { withFileTypes: true })) {
      const full = path.join(folder, item.name);
      if (Object.keys(found).length >= 8) return;
      if (item.isDirectory()) look(full);
      else if (item.isFile() && statSync(full).mtimeMs >= since) found[path.relative(root, full)] = cut(readFileSync(full, 'utf8'), 2000);
    }
  };
  look(root);
  return found;
}
export function runProgram(program, args = [], given = '') {
  const root = projectCopy();
  const { input = '', files = {} } = typeof given === 'string' ? { input: given } : given ?? {};
  for (const [name, content] of Object.entries(files)) {
    const file = path.resolve(root, name);
    if (path.relative(root, file).startsWith('..')) throw new Error('A file for the program must lie inside the project: ' + name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  const file = path.resolve(root, String(program));
  const words = (Array.isArray(args) ? args : [args]).map(String);
  // File times may be kept to the millisecond only, and the files just given are not the program's own.
  const wait = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(wait, 0, 0, 15);
  const since = Date.now() - 5;
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let size = 0;
    let timedOut = false;
    const keep = (list) => (chunk) => { size += chunk.length; if (size < 4 * 1024 * 1024) list.push(chunk); };
    const child = spawn(file.endsWith('.py') ? (process.env.CODOPTIC_PYTHON || 'python3') : process.execPath, [file, ...words], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = (exitCode, signal) => {
      clearTimeout(timer);
      resolve({ exitCode, signal, timedOut, stdout: cut(Buffer.concat(out).toString('utf8'), PROGRAM_CHARS), stderr: cut(Buffer.concat(err).toString('utf8'), PROGRAM_CHARS), filesWritten: written(root, since) });
    };
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); finish(null, 'SIGKILL'); }, PROGRAM_LIMIT_MS);
    child.stdout.on('data', keep(out));
    child.stderr.on('data', keep(err));
    // Standard input is closed at once: a program that waits for it reads the end, and does not hang.
    child.stdin.on('error', () => {});
    child.stdin.end(String(input));
    child.on('error', (error) => { err.push(Buffer.from(String(error.message))); finish(null, null); });
    child.on('close', finish);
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
# A command-line program is run, never imported: it reads its arguments and may exit. It runs in a copy of the project that is thrown away.
import shutil
import subprocess
import sys
import time
PROGRAM_SECONDS = 20
MOST_FILES = 20000
LEFT_BEHIND = {'.git', '.agent', '.next', '.venv', 'venv', '__pycache__'}
def _cut(text, most=20000):
    if isinstance(text, bytes):
        text = text.decode('utf-8', 'replace')
    text = text or ''
    return text if len(text) <= most else text[:most * 2 // 5] + '\\n[' + str(len(text) - most) + ' ${NOT_SHOWN}]\\n' + text[-(most * 3 // 5):]
_seen = [0]
def _skip(folder, names):
    _seen[0] += len(names)
    if _seen[0] > MOST_FILES:
        raise RuntimeError('The project is too large to run its program in a copy.')
    return [name for name in names if name in LEFT_BEHIND or name == 'node_modules']
def _copy():
    source, target = os.environ['CODOPTIC_PROGRAM_ROOT'], os.environ['CODOPTIC_PROGRAM_COPY']
    if not os.path.isdir(target):
        shutil.copytree(source, target, symlinks=True, ignore=_skip)
        if os.path.isdir(os.path.join(source, 'node_modules')):
            os.symlink(os.path.join(source, 'node_modules'), os.path.join(target, 'node_modules'))
    return target
def _written(root, since):
    found = {}
    for folder, folders, names in os.walk(root):
        folders[:] = [name for name in folders if name not in LEFT_BEHIND]
        for name in names:
            full = os.path.join(folder, name)
            if len(found) < 8 and os.path.isfile(full) and os.path.getmtime(full) >= since:
                with open(full, 'rb') as file:
                    found[os.path.relpath(full, root)] = _cut(file.read(), 2000)
    return found
def run_program(program, args=(), input='', files=None):
    root = _copy()
    for name, content in (files or {}).items():
        file = os.path.normpath(os.path.join(root, name))
        if not file.startswith(root + os.sep):
            raise ValueError('A file for the program must lie inside the project: ' + name)
        os.makedirs(os.path.dirname(file), exist_ok=True)
        with open(file, 'w') as out:
            out.write(content)
    file = os.path.join(root, program)
    words = [args] if isinstance(args, str) else list(args)
    command = [sys.executable if file.endswith('.py') else 'node', file] + [str(item) for item in words]
    time.sleep(0.015)
    since = time.time() - 0.005
    try:
        done = subprocess.run(command, input=input, capture_output=True, text=True, cwd=root, timeout=PROGRAM_SECONDS)
        result = {'exitCode': done.returncode, 'signal': None, 'timedOut': False, 'stdout': _cut(done.stdout), 'stderr': _cut(done.stderr)}
    except subprocess.TimeoutExpired as late:
        result = {'exitCode': None, 'signal': None, 'timedOut': True, 'stdout': _cut(late.stdout), 'stderr': _cut(late.stderr)}
    return {**result, 'filesWritten': _written(root, since)}
`;

/** Puts the helper beside the tests for as long as `work` takes, and removes it and anything a probe left. */
export async function withBench<T>(root: string, bench: TestBench, work: () => Promise<T>): Promise<T> {
  const helper = path.join(root, helperFile(bench));
  // The first folder this had to make, when the project has none by that name.
  const made = await mkdir(path.dirname(helper), { recursive: true });
  await writeFile(helper, bench.kind === 'go' ? goShow(bench.package ?? 'main') : bench.kind === 'pytest' ? SHOW_PYTHON : helper.endsWith('.ts') ? `// @ts-nocheck\n${SHOW_SCRIPT}` : SHOW_SCRIPT);
  try {
    return await work();
  } finally {
    await rm(helper, { force: true });
    // An empty tests folder beside the project's own test folder was left in every project this looked at (2 January 2027).
    if (made) await removeEmptyFolders(path.dirname(helper), made);
    await removeEmptyFolders(path.join(root, '.agent', 'tests'), path.join(root, '.agent'));
  }
}

/** Go probes share one package, and `go test` builds all of it: they run one at a time, so no probe sees another's half-written file. */
const goRuns = new Map<string, Promise<unknown>>();
function inTurn<T>(root: string, work: () => Promise<T>): Promise<T> {
  const next = (goRuns.get(root) ?? Promise.resolve()).catch(() => undefined).then(work);
  goRuns.set(root, next);
  return next;
}

export async function runProbe(root: string, bench: TestBench, id: string, code: string, signal?: AbortSignal, terminal: Pick<TerminalRunner, 'run'> = new TerminalRunner()): Promise<ProbeRun> {
  if (bench.kind === 'go') return inTurn(root, () => runGoProbe(root, bench, id, code, signal, terminal));
  return runFileProbe(root, bench, id, code, signal, terminal);
}

async function runGoProbe(root: string, bench: TestBench, id: string, code: string, signal: AbortSignal | undefined, terminal: Pick<TerminalRunner, 'run'>): Promise<ProbeRun> {
  const file = probeFile(bench, id);
  const full = path.join(root, file);
  const shownAt = path.join(root, '.agent', 'tests', `${NAME}-${id}-${process.pid}.txt`);
  await mkdir(path.dirname(shownAt), { recursive: true });
  const away = await mkdtemp(path.join(await realpath(tmpdir()), 'codoptic-program-'));
  const pkgDir = path.posix.relative(bench.home || '.', bench.folder) || '.';
  try {
    await writeFile(full, `${GO_MARK}\n${code}`);
    const ran = await terminal.run({ kind: 'test', command: 'env', args: [`CODOPTIC_SHOW_FILE=${shownAt}`, `CODOPTIC_PROGRAM_ROOT=${await realpath(root)}`, `CODOPTIC_PROGRAM_COPY=${path.join(away, 'project')}`, 'GOPROXY=off', 'GOTOOLCHAIN=local', 'GOFLAGS=-mod=readonly', 'go', 'test', '-count=1', '-run', `^${GO_PROBE_PREFIX}`, `./${pkgDir}`], cwd: path.join(root, bench.home), timeoutMs: TEST_LIMIT_MS, reason: 'Independent check of the request' } as TerminalCommand, root, signal, { sandbox: true, offline: true });
    const output = ran.output.slice(-3_000);
    // A dependency the module cache does not hold says nothing about the code: nothing here can run it, and that is named.
    if (GO_NOT_DOWNLOADED.test(ran.output)) return { shown: null, output, unrunnable: 'not checked: Go (a dependency is not downloaded)' };
    // A build failure in a file that is not the probe's or its helper is the package's own tests, which do not build: the code is not judged.
    const probeFiles = [path.posix.basename(file), 'codoptic_show_test.go'];
    const failures = [...ran.output.matchAll(/^(\S+\.go):\d+/gm)].map((match) => path.posix.basename(match[1]!));
    if (/\[(?:setup|build) failed\]/.test(ran.output) && failures.some((name) => !probeFiles.includes(name))) return { shown: null, output, unrunnable: 'not checked: Go (its tests do not build)' };
    const shown = await readFile(shownAt, 'utf8').then((text) => text.slice(0, SHOWN_CHARS), () => null);
    return { shown, output };
  } finally {
    await rm(full, { force: true });
    await rm(shownAt, { force: true });
    await rm(away, { recursive: true, force: true });
  }
}

async function runFileProbe(root: string, bench: TestBench, id: string, code: string, signal?: AbortSignal, terminal: Pick<TerminalRunner, 'run'> = new TerminalRunner()): Promise<ProbeRun> {
  const file = probeFile(bench, id);
  const full = path.join(root, file);
  const shownAt = path.join(root, '.agent', 'tests', `${NAME}-${id}-${process.pid}.txt`);
  await mkdir(path.dirname(shownAt), { recursive: true });
  // Its real path: a program that asks whether it was started itself compares the two.
  const away = await mkdtemp(path.join(await realpath(tmpdir()), 'codoptic-program-'));
  const sockets = bench.kind === 'pytest' ? null : await socketFolder();
  const local = path.posix.relative(bench.home || '.', file);
  const commands: Record<BenchKind, { command: string; args: string[] }> = {
    vitest: { command: 'npx', args: ['--no-install', 'vitest', 'run', local] },
    jest: { command: 'npx', args: ['--no-install', 'jest', '--runTestsByPath', local] },
    node: { command: 'node', args: [...(bench.flags ?? []), '--test', local] },
    pytest: { command: bench.python?.command ?? 'python3', args: [...(bench.python?.args ?? ['-m', 'pytest']), local, '-q', '-p', 'no:cacheprovider'] },
    go: { command: 'go', args: [] },
  };
  try {
    await writeFile(full, code);
    const { command, args } = commands[bench.kind];
    const ran = await terminal.run({ kind: 'test', command: 'env', args: [`CODOPTIC_SHOW_FILE=${shownAt}`, `CODOPTIC_PROGRAM_ROOT=${await realpath(root)}`, `CODOPTIC_PROGRAM_COPY=${path.join(away, 'project')}`, ...(sockets ? [`CODOPTIC_SOCKETS=${sockets}`] : []), command, ...args], cwd: path.join(root, bench.home), timeoutMs: TEST_LIMIT_MS, reason: 'Independent check of the request' } as TerminalCommand, root, signal, { sandbox: true, offline: true, ...(sockets ? { sockets } : {}) });
    const shown = await readFile(shownAt, 'utf8').then((text) => text.slice(0, SHOWN_CHARS), () => null);
    return { shown, output: ran.output.slice(-3_000) };
  } finally {
    await rm(full, { force: true });
    await rm(shownAt, { force: true });
    await rm(away, { recursive: true, force: true });
    if (sockets) await rm(sockets, { recursive: true, force: true });
  }
}

/**
 * A probe with what can be put right without asking for it again (28 Dec 2026: 39 of 43 first probes of one project did not load, for the
 * first of these, and 12 of 47 of another came back for the second):
 * - `require` in a file that has imports, where it has to be made;
 * - `as any`, taken out: the type checker then says whether the call is a real one.
 */
export function mended(bench: TestBench, code: string): string {
  if (bench.kind === 'pytest' || bench.kind === 'go') return code;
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
  // A Go probe is in the package of the code: every name there is the project's own.
  if (/^package\s+\w+/m.test(code)) return true;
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
  // A name in the title of the test or in a comment calls nothing: one probe wrote down what it expected and showed that (2 January 2027).
  const called = code.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '').replace(/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"/g, "''");
  return imports.some(({ names }) => names.replace(/\btype\b/g, '').split(/[\s,{}()*]+|\bas\b/).some((name) => /^[A-Za-z_$][\w$]*$/.test(name) && (called.match(new RegExp(`(?<![\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`, 'g')) ?? []).length > 1));
}

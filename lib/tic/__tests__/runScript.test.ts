import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { seatbeltWorks } from '@/lib/code-space/runtime/sandboxRuntime';
import { buildScriptProfile, interpreterPrefixOf } from '../script/profile';
import { runSandboxed, interpreterFor, type RunInput, type RunResult } from '../script/run';
import { changedBetween, languageOf, lastLines, scriptTools, withPackages } from '../tools/script';
import { madeFileMark } from '../store';
import type { ToolContext } from '../tool';
import { useStateDir } from './adversary-harness';

useStateDir();

const SANDBOX = process.platform === 'darwin' && seatbeltWorks();
const ctx = (over: Partial<ToolContext> = {}): ToolContext => ({ ticId: 'tic_script', via: 'mac', ...over });

let folder: string;
let outside: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-script-folder-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'tic-script-outside-'));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await rm(outside, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('run_script: the parts that need no sandbox', () => {
  it('reads the language however it is written, and refuses anything else', () => {
    expect(languageOf('Python3')).toBe('python');
    expect(languageOf('py')).toBe('python');
    expect(languageOf('node')).toBe('javascript');
    expect(languageOf('ruby')).toBeUndefined();
  });

  it('keeps the end of a long output', () => {
    const long = Array.from({ length: 100 }, (_, index) => `line ${index}`).join('\n');
    expect(lastLines(long).split('\n')).toHaveLength(30);
    expect(lastLines(long).endsWith('line 99')).toBe(true);
  });

  it('names the new and changed files, and leaves out the script itself', () => {
    const before = new Map([['/t/a.txt', '1:1'], ['/t/scripts/s.py', '5:5']]);
    const after = new Map([['/t/a.txt', '2:2'], ['/t/b.txt', '3:3'], ['/t/scripts/s.py', '5:5'], ['/t/.versions/a.txt.1', '1:1']]);
    expect(changedBetween(before, after, '/t/scripts/s.py')).toEqual(['/t/a.txt', '/t/b.txt']);
  });

  it('builds a profile that writes only in the folder and the run’s folder, reads no home or temporary folders, and starts no apps', () => {
    const profile = buildScriptProfile({ folder: '/Users/someone/Tic', tmp: '/var/folders/x/T/tic-run-1', interpreterPrefix: '/usr' });
    expect(profile).toContain('(deny network*)');
    expect(profile).toContain('(deny file-write*)');
    expect(profile).toContain('(subpath "/Users")');
    expect(profile).toContain('(deny file-read-data (subpath "/Users")');
    expect(profile).toContain('(literal "/usr/bin/open")');
    expect(profile).toContain('(subpath "/Applications")');
    // The allow for reading names the operations, because an allow for file-read* does not win over the deny (measured, 31 Dec 2026).
    expect(profile).toContain('(allow file-read-data file-read-metadata');
  });

  it('finds the interpreter’s own folder, never the root or the home folder', () => {
    expect(interpreterPrefixOf('/usr/bin/python3', '/Users/someone')).toBe('/usr');
    // A real file in a folder named bin, made here: on Linux /bin is a link to /usr/bin, so the system's own /bin/sh is not used.
    const dir = mkdtempSync(path.join(os.tmpdir(), 'tic-interp-'));
    try {
      mkdirSync(path.join(dir, 'lib', 'bin'), { recursive: true });
      writeFileSync(path.join(dir, 'lib', 'bin', 'sh'), '');
      expect(interpreterPrefixOf(path.join(dir, 'lib', 'bin', 'sh'), '/Users/someone')).toBe(path.join(realpathSync(dir), 'lib'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    expect(interpreterFor('python', () => false)).toBeUndefined();
    expect(interpreterFor('python', (file) => file === '/opt/homebrew/bin/python3')).toEqual({ command: '/opt/homebrew/bin/python3', args: ['-I', '-B'] });
    // Without Apple's tools this one is a stub that opens an install window.
    expect(interpreterFor('python', (file) => file === '/usr/bin/python3')).toBeUndefined();
  });

  it('uses the private Python environment and npm folder for a script when packages were installed for it', () => {
    const base = { command: '/usr/bin/python3', args: ['-I', '-B'] };
    const venv = path.join(folder, 'python', 'venv', 'bin', 'python');
    expect(withPackages(folder, 'python', base, (file) => file === venv)).toEqual({ ...base, command: venv });
    expect(withPackages(folder, 'python', base, () => false)).toEqual(base);
    const modules = path.join(folder, 'npm', 'node_modules');
    expect(withPackages(folder, 'javascript', { command: 'node', args: [] }, (file) => file === modules)).toEqual({ command: 'node', args: [], env: { NODE_PATH: modules } });
  });

  it('is not offered at all when the sandbox cannot run here', () => {
    expect(scriptTools({ folder, available: false })).toEqual([]);
    expect(scriptTools({ folder, available: true }).map((tool) => tool.spec.name)).toEqual(['run_script']);
  });
});

describe('run_script: the tool, with a fake runner', () => {
  // The fake runner never starts a program, so the interpreter is a name: whether this computer has Python is not what is checked here.
  const fakeInterpreter = () => ({ command: '/fake/python3', args: ['-I', '-B'] });
  const fakeRun = (result: Partial<RunResult> = {}) => {
    const calls: RunInput[] = [];
    const run = async (input: RunInput): Promise<RunResult> => {
      calls.push(input);
      // The script "writes" a file in the folder, as a real run would.
      await writeFile(path.join(folder, 'made.txt'), 'made');
      return { code: 0, stdout: 'done\n', stderr: '', timedOut: false, stopped: false, overMemory: false, outputCut: false, ...result };
    };
    return { run, calls };
  };

  it('saves the script, runs it, and reports the exit code and the files it made', async () => {
    const { run, calls } = fakeRun();
    const tool = scriptTools({ folder, available: true, interpreter: fakeInterpreter, run })[0]!;
    const outcome = await tool.run({ language: 'python', code: 'print("done")', name: 'Totals', seconds: 9999 }, ctx());
    expect(outcome.failed).toBeUndefined();
    expect(outcome.text).toContain('Exit code 0.');
    expect(outcome.text).toContain('Files it made: made.txt.');
    expect(calls[0]!.seconds).toBe(600);
    const saved = calls[0]!.file;
    expect(saved.startsWith(path.join(folder, 'scripts'))).toBe(true);
    expect(await readFile(saved, 'utf8')).toBe('print("done")');
    expect(await madeFileMark('tic_script', path.join(folder, 'made.txt'))).toMatchObject({ private: false, outside: false });
  });

  it('caps the time at ten minutes, and uses sixty seconds when none is given', async () => {
    const { run, calls } = fakeRun();
    const tool = scriptTools({ folder, available: true, interpreter: fakeInterpreter, run })[0]!;
    await tool.run({ language: 'js', code: 'console.log(1)' }, ctx());
    await tool.run({ language: 'js', code: 'console.log(1)', seconds: 0.2 }, ctx());
    expect(calls.map((call) => call.seconds)).toEqual([60, 1]);
  });

  it('marks the output private when the conversation is private, and outside when outside words are in view', async () => {
    const { run } = fakeRun();
    const tool = scriptTools({ folder, available: true, interpreter: fakeInterpreter, run })[0]!;
    expect(await tool.run({ language: 'python', code: 'print(1)' }, ctx({ private: true }))).toMatchObject({ private: true });
    expect(await tool.run({ language: 'python', code: 'print(1)' }, ctx({ untrusted: true }))).toMatchObject({ untrusted: true });
  });

  it('is a failure when the script exits with an error, or is stopped', async () => {
    const tool = scriptTools({ folder, available: true, interpreter: fakeInterpreter, run: fakeRun({ code: 2, stderr: 'boom' }).run })[0]!;
    const failed = await tool.run({ language: 'python', code: 'raise SystemExit(2)' }, ctx());
    expect(failed).toMatchObject({ failed: true });
    expect(failed.text).toContain('Errors:\nboom');
    const stopped = scriptTools({ folder, available: true, interpreter: fakeInterpreter, run: fakeRun({ code: null, timedOut: true }).run })[0]!;
    expect((await stopped.run({ language: 'python', code: 'while True: pass', seconds: 1 }, ctx())).text).toContain('stopped after 1 seconds');
  });

  it('refuses an unknown language, an empty script and one too long', async () => {
    const tool = scriptTools({ folder, available: true, interpreter: fakeInterpreter, run: fakeRun().run })[0]!;
    expect(await tool.run({ language: 'ruby', code: 'x' }, ctx())).toMatchObject({ failed: true });
    expect(await tool.run({ language: 'python', code: '  ' }, ctx())).toMatchObject({ failed: true });
    expect(await tool.run({ language: 'python', code: 'x'.repeat(200_001) }, ctx())).toMatchObject({ failed: true });
  });
});

describe.skipIf(!SANDBOX)('run_script: the real Mac sandbox (sandbox-exec, this Mac)', () => {
  /** Runs a script the way the tool does, with the folder and outside paths given to it. */
  async function scriptRun(language: 'python' | 'javascript', code: string, options: { seconds?: number; memoryBytes?: number; signal?: AbortSignal } = {}) {
    const interpreter = interpreterFor(language, existsSync);
    if (!interpreter) throw new Error(`no ${language} here`);
    const file = path.join(folder, `${language}-probe.${language === 'python' ? 'py' : 'js'}`);
    await writeFile(file, code);
    return runSandboxed({ interpreter, folder, file, seconds: options.seconds ?? 20, memoryBytes: options.memoryBytes, signal: options.signal });
  }

  it('runs a script and returns what it printed', async () => {
    const result = await scriptRun('python', 'print("hello from the folder")');
    expect(result.code).toBe(0);
    expect(result.stdout.trim()).toBe('hello from the folder');
  });

  it('writes inside its own folder, and is refused everywhere else', async () => {
    const secret = path.join(outside, 'secret.txt');
    const other = path.join(outside, 'written.txt');
    await writeFile(secret, 'secret-words');
    await mkdir(path.join(folder, 'sub'), { recursive: true });
    const result = await scriptRun('python', [
      'import socket, subprocess',
      'def probe(label, fn):',
      '    try:',
      '        print(label, "ALLOWED", fn())',
      '    except Exception as error:',
      '        print(label, "REFUSED", type(error).__name__)',
      `probe("read outside", lambda: open(${JSON.stringify(secret)}).read()[:6])`,
      `probe("write outside", lambda: open(${JSON.stringify(other)}, "w").write("x"))`,
      'probe("write inside", lambda: open("sub/inside.txt", "w").write("ok"))',
      'probe("network", lambda: socket.create_connection(("127.0.0.1", 9), timeout=2).close())',
      'probe("open an app", lambda: subprocess.run(["open", "--help"], capture_output=True, timeout=5).returncode)',
    ].join('\n'));
    const lines = result.stdout.trim().split('\n');
    expect(lines).toEqual([
      'read outside REFUSED PermissionError',
      'write outside REFUSED PermissionError',
      'write inside ALLOWED 2',
      'network REFUSED PermissionError',
      'open an app REFUSED PermissionError',
    ]);
    expect(existsSync(other)).toBe(false);
    expect(await readFile(path.join(folder, 'sub', 'inside.txt'), 'utf8')).toBe('ok');
  });

  it('refuses the same reads and writes from JavaScript', async () => {
    const secret = path.join(outside, 'secret.txt');
    await writeFile(secret, 'secret-words');
    const result = await scriptRun('javascript', [
      "const fs = require('fs');",
      `try { fs.readFileSync(${JSON.stringify(secret)}, 'utf8'); console.log('read outside ALLOWED'); } catch (e) { console.log('read outside REFUSED', e.code); }`,
      `try { fs.writeFileSync(${JSON.stringify(path.join(outside, 'js.txt'))}, 'x'); console.log('write outside ALLOWED'); } catch (e) { console.log('write outside REFUSED', e.code); }`,
      `fs.writeFileSync('inside-js.txt', 'ok'); console.log('write inside ALLOWED');`,
    ].join('\n'));
    expect(result.stdout.trim().split('\n')).toEqual(['read outside REFUSED EPERM', 'write outside REFUSED EPERM', 'write inside ALLOWED']);
  });

  it('passes none of the person’s environment to the script', async () => {
    const before = process.env.TIC_TEST_SECRET_VALUE;
    process.env.TIC_TEST_SECRET_VALUE = 'do-not-pass';
    try {
      const result = await scriptRun('python', 'import os\nprint(os.environ.get("TIC_TEST_SECRET_VALUE", "none"))');
      expect(result.stdout.trim()).toBe('none');
    } finally {
      if (before === undefined) delete process.env.TIC_TEST_SECRET_VALUE;
      else process.env.TIC_TEST_SECRET_VALUE = before;
    }
  });

  it('loads a package from the private npm folder, and cannot change what is there', async () => {
    const packages = path.join(outside, 'packages');
    const modules = path.join(packages, 'npm', 'node_modules', 'probe-pkg');
    await mkdir(modules, { recursive: true });
    await writeFile(path.join(modules, 'index.js'), 'module.exports = { value: 42 };');
    const interpreter = { ...interpreterFor('javascript', existsSync)!, env: { NODE_PATH: path.join(packages, 'npm', 'node_modules') } };
    const file = path.join(folder, 'uses-package.js');
    await writeFile(file, `console.log(require('probe-pkg').value); try { require('fs').writeFileSync(${JSON.stringify(path.join(modules, 'index.js'))}, 'planted'); console.log('CHANGED'); } catch (e) { console.log(e.code); }`);
    const result = await runSandboxed({ interpreter, folder, file, packages, seconds: 20 });
    expect(result.code).toBe(0);
    expect(result.stdout.trim().split('\n')).toEqual(['42', 'EPERM']);
  });

  it('cannot read the clipboard or reach the Mac’s other services', async () => {
    // Only how much came back is printed, never the words.
    const result = await scriptRun('python', 'import subprocess\nr = subprocess.run(["/usr/bin/pbpaste"], capture_output=True)\nprint(len(r.stdout), r.returncode != 0)');
    expect(result.stdout.trim()).toBe('0 True');
  });

  it('stops a script that runs past its time', async () => {
    const result = await scriptRun('python', 'while True:\n    pass', { seconds: 1 });
    expect(result.timedOut).toBe(true);
    expect(result.code).not.toBe(0);
  });

  it('stops a script when Stop is pressed', async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 400);
    const result = await scriptRun('python', 'while True:\n    pass', { seconds: 30, signal: controller.signal });
    expect(result.stopped).toBe(true);
  });

  it('stops a script that uses more memory than its limit', async () => {
    const result = await scriptRun('python', 'data = bytearray(400 * 1024 * 1024)\nimport time\ntime.sleep(5)', { seconds: 20, memoryBytes: 150 * 1024 * 1024 });
    expect(result.overMemory).toBe(true);
  });

  it('keeps only a capped amount of output', async () => {
    const result = await scriptRun('python', 'print("x" * 200000)');
    expect(result.outputCut).toBe(true);
    expect(result.stdout.length).toBeLessThanOrEqual(64 * 1024);
  });
});

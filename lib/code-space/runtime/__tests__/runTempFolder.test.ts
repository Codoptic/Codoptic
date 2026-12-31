import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decideShellCommand } from '../shell/policy';
import { ensureRunTempDir, runTempDir } from '../runTempDir';
import { TerminalRunner } from '../terminalRunner';

// QA pass 3 X7 and QA3-13: the shell writes freely under its own per-run temp folder. Owner decision (31 Dec 2026): /tmp, /private/tmp
// and the folder in $TMPDIR are free too. Other folders under /var/folders still ask.

let base: string;
beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), 'run-temp-test-'));
});
afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

const ROOT = '/Users/someone/project';
const verdict = (line: string, tempDir?: string) => decideShellCommand(line, { root: ROOT, cwd: ROOT, ...(tempDir ? { tempDir } : {}) }).verdict;

describe('the run temp folder name', () => {
  it('is stable for a run, differs between runs, and sits under the temp base', () => {
    expect(runTempDir('run:1', base)).toBe(runTempDir('run:1', base));
    expect(runTempDir('run:1', base)).not.toBe(runTempDir('run:2', base));
    expect(path.dirname(runTempDir('run:1', base))).toBe(base);
  });
  it('cannot be steered out of the base by a hostile run id', () => {
    for (const id of ['../../etc', '/etc/passwd', '..', '...', 'a/b/../../..', '']) {
      const dir = runTempDir(id, base);
      expect(path.dirname(dir)).toBe(base);
      expect(path.basename(dir)).toMatch(/^codoptic-[A-Za-z0-9._-]+$/);
    }
  });
  it('is created private to the user', async () => {
    const dir = ensureRunTempDir('run:9', base);
    expect(dir).toBeTruthy();
    const info = await stat(dir!);
    expect(info.isDirectory()).toBe(true);
    if (process.platform !== 'win32') expect(info.mode & 0o077).toBe(0);
  });
});

describe('writes outside the project, with a run temp folder', () => {
  const tempDir = '/var/folders/zz/abc/T/codoptic-run_1';
  it('lets the run write inside its own folder, by path or through TMPDIR', () => {
    expect(verdict(`echo hi > ${tempDir}/out.txt`, tempDir)).toBe('allow');
    expect(verdict(`cp a.txt ${tempDir}/b.txt`, tempDir)).toBe('allow');
    expect(verdict('echo hi > $TMPDIR/out.txt', tempDir)).toBe('allow');
    expect(verdict('echo hi > ${TMPDIR}/out.txt', tempDir)).toBe('allow');
    expect(verdict('echo hi > /dev/null', tempDir)).toBe('allow');
  });
  it('writes in /tmp and /private/tmp without asking (owner decision, 31 Dec 2026)', () => {
    expect(verdict('echo hi > /tmp/out.txt', tempDir)).toBe('allow');
    expect(verdict('echo hi > /private/tmp/other/out.txt', tempDir)).toBe('allow');
    expect(verdict('cp a.txt /tmp/b.txt', tempDir)).toBe('allow');
  });
  it('asks about other folders under /var/folders, and about a sibling of the run folder', () => {
    expect(verdict('echo hi > /var/folders/zz/abc/T/someone-elses.txt', tempDir)).toBe('ask');
    expect(verdict(`echo hi > ${tempDir}-sibling/out.txt`, tempDir)).toBe('ask');
  });
  it('does not let ".." walk out of the folder', () => {
    expect(verdict(`echo hi > ${tempDir}/../elsewhere.txt`, tempDir)).toBe('ask');
    expect(verdict('echo hi > $TMPDIR/../elsewhere.txt', tempDir)).toBe('ask');
  });
  it('still asks about a path built from some other variable', () => {
    expect(verdict('echo hi > $HOME/out.txt', tempDir)).toBe('ask');
    expect(verdict('echo hi > $TMPDIRX/out.txt', tempDir)).toBe('ask');
  });
  it('keeps the old behaviour for a caller that names no folder (the person typing in the terminal pane)', () => {
    expect(verdict('echo hi > /tmp/out.txt')).toBe('allow');
  });
});

describe('the shell gets the folder as TMPDIR', () => {
  it('creates it and sets TMPDIR for the child', async () => {
    const dir = path.join(base, 'codoptic-child');
    const result = await new TerminalRunner().run({ command: process.execPath, args: ['-e', 'process.stdout.write(process.env.TMPDIR || "")'], timeoutMs: 20_000 } as never, base, undefined, { allowRisky: true, tempDir: dir });
    expect(result.output.trim()).toBe(dir);
    expect((await stat(dir)).isDirectory()).toBe(true);
  }, 40_000);
});

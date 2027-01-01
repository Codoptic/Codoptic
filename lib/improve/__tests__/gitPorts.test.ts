// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { freezeMeasure } from '../frozen';
import { gitFolderPorts } from '../gitPorts';
import { runImprove } from '../loop';
import { runMeasure } from '../measure';
import { COMMAND, makeProject } from './loopHarness';
import type { LoopSettings, LoopState } from '../state';

let base: string;
let project: string;
let folderRoot: string;
const git = (cwd: string, args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t.invalid', ...args], { cwd, encoding: 'utf8' }).trim();

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'improve-git-'));
  project = await makeProject(base, 200);
  folderRoot = path.join(base, 'loop-folders');
  git(project, ['init', '-q']);
  git(project, ['add', '-A']);
  git(project, ['commit', '-q', '-m', 'start']);
});

afterEach(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

describe('gitFolderPorts', () => {
  it('a try is a detached folder outside the project; a change is committed there and named, and the project is untouched', async () => {
    const ports = gitFolderPorts({ projectRoot: project, folderRoot });
    const start = await ports.head();
    await ports.makeFolder('bench-try-1', start);
    const folder = ports.pathOf('bench-try-1');
    expect(folder.startsWith(project)).toBe(false);
    await fs.writeFile(path.join(folder, 'src', 'speed.ts'), 'export const DELAY = 150;\n');
    expect(await ports.changedFiles(folder, start)).toEqual(['src/speed.ts']);
    expect(await ports.diffText(folder, start)).toMatch(/DELAY = 150/);
    const commit = await ports.commitFolder(folder, 'Improve: lower the delay');
    expect(commit).toMatch(/^[0-9a-f]{40}$/);
    await ports.nameBranch('improve/bench/1', commit!);
    expect(git(project, ['rev-parse', 'improve/bench/1'])).toBe(commit);
    expect(await fs.readFile(path.join(project, 'src', 'speed.ts'), 'utf8')).toBe('export const DELAY = 200;\n');
    expect(git(project, ['status', '--porcelain'])).toBe('');
    // The commit has no personal identity: the fixed loop identity.
    expect(git(project, ['log', '-1', '--format=%an <%ae>', commit!])).toBe('Codoptic improve <improve@codoptic.invalid>');
  });

  it('a folder with no change commits nothing', async () => {
    const ports = gitFolderPorts({ projectRoot: project, folderRoot });
    await ports.makeFolder('bench-try-2', await ports.head());
    expect(await ports.commitFolder(ports.pathOf('bench-try-2'), 'nothing')).toBeNull();
  });

  it('removing a folder removes its worktree too, and the project is not affected', async () => {
    const ports = gitFolderPorts({ projectRoot: project, folderRoot });
    await ports.makeFolder('bench-try-3', await ports.head());
    await ports.removeFolder('bench-try-3');
    await expect(fs.stat(ports.pathOf('bench-try-3'))).rejects.toThrow();
    expect(git(project, ['worktree', 'list'])).not.toMatch(/bench-try-3/);
  });

  it('a folder name that could escape the loop folder is refused', () => {
    const ports = gitFolderPorts({ projectRoot: project, folderRoot });
    expect(() => ports.pathOf('../../etc')).toThrow();
  });
});

describe('the loop on a real git project', () => {
  it('keeps a measured gain as a commit on a branch, and the project never changes', async () => {
    const ports = gitFolderPorts({ projectRoot: project, folderRoot });
    const stateFolder = path.join(base, 'state', 'frozen');
    const frozen = await freezeMeasure({ folder: stateFolder, projectRoot: project, command: COMMAND, specs: [{ kind: 'file', rel: 'scripts/bench.mjs' }] });
    const settings: LoopSettings = {
      id: 'bench',
      projectRoot: project,
      command: COMMAND,
      rule: { kind: 'line', pattern: 'time: (\\d+) ms' },
      direction: 'lower',
      runsPerMeasure: 3,
      maxRuns: 3,
      noGainRounds: 8,
      maxRounds: 1,
      timeLimitMs: 3_600_000,
      measureTimeoutMs: 20_000,
    };
    const state: LoopState = {
      version: 1,
      settings,
      status: 'ready',
      note: '',
      start: null,
      best: null,
      frozen,
      rounds: [],
      ruledOut: [],
      running: null,
      usedMs: 0,
      owner: null,
      createdAt: 1,
      updatedAt: 1,
    };
    const projectBefore = await fs.readFile(path.join(project, 'src', 'speed.ts'), 'utf8');
    const result = await runImprove(state, {
      ...ports,
      agent: async (folder) => {
        await fs.writeFile(path.join(folder, 'src', 'speed.ts'), 'export const DELAY = 150;\n');
        return { idea: 'lower the delay' };
      },
      runChecks: async () => ({ ok: true, detail: '' }),
      measure: (folder, opts) => runMeasure({ command: COMMAND, cwd: folder, rule: settings.rule, timeoutMs: 20_000, signal: opts.signal }),
    }, { signal: new AbortController().signal, persist: async () => undefined });
    const kept = result.rounds[0]!;
    expect(kept).toMatchObject({ status: 'kept', bestMedian: 200, trialMedian: 150 });
    expect(git(project, ['rev-parse', kept.branch!])).toBe(kept.commit);
    expect(git(project, ['show', `${kept.branch}:src/speed.ts`])).toBe('export const DELAY = 150;');
    expect(await fs.readFile(path.join(project, 'src', 'speed.ts'), 'utf8')).toBe(projectBefore);
    expect(git(project, ['status', '--porcelain'])).toBe('');
  });
});

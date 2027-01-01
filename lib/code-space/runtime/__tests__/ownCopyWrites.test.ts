// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { locateToolFile } from '../repoMap';
import { buildBwrapArgs } from '../sandboxLinux';
import { buildSeatbeltProfile } from '../sandboxRuntime';

/**
 * A conversation or a helper with its own copy works inside Codoptic's state folder (projects/<project>/worktrees/<id>). That copy is
 * open to it; the rest of the state folder (trust, rules, other copies) stays closed. Both homes of the state are tested: the
 * default, ~/.codoptic, which is what people use, and CODOPTIC_STATE_DIR.
 */
describe.each(['the default state folder', 'CODOPTIC_STATE_DIR'])('a run in its own copy, with %s', (which) => {
  const saved = { state: process.env.CODOPTIC_STATE_DIR, home: process.env.HOME };
  let home: string;
  let projects: string;
  let own: string;
  let closed: string[];

  beforeEach(() => {
    home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'own-')));
    process.env.HOME = home;
    if (which === 'CODOPTIC_STATE_DIR') process.env.CODOPTIC_STATE_DIR = path.join(home, 'moved');
    else delete process.env.CODOPTIC_STATE_DIR;
    projects = which === 'CODOPTIC_STATE_DIR' ? path.join(home, 'moved') : path.join(home, '.codoptic', 'projects');
    own = path.join(projects, 'demo-1a2b', 'worktrees', 'helper-1');
    closed = [
      path.join(projects, 'demo-1a2b', 'worktrees', 'helper-10', 'a.txt'),
      path.join(projects, 'demo-1a2b', 'permissions', 'rules.json'),
      path.join(projects, 'other-3c4d', 'worktrees', 'helper-1', 'a.txt'),
      path.join(projects, 'trust.json'),
      path.join(home, '.codoptic', 'trust.json'),
    ];
    for (const file of [path.join(own, 'src', 'a.ts'), ...closed]) mkdirSync(path.dirname(file), { recursive: true });
  });

  afterEach(() => {
    if (saved.state === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = saved.state;
    if (saved.home === undefined) delete process.env.HOME; else process.env.HOME = saved.home;
  });

  it('the file tools reach the copy, by a relative and by a full path, and nothing else of the state folder', () => {
    expect(locateToolFile(own, [], 'src/a.ts')).not.toBeNull();
    expect(locateToolFile(own, [], path.join(own, 'src', 'a.ts'))).not.toBeNull();
    for (const file of closed) {
      expect(locateToolFile(own, [], file), file).toBeNull();
      expect(locateToolFile(own, [home], file), file).toBeNull();
      expect(locateToolFile(own, [], path.relative(own, file)), file).toBeNull();
    }
  });

  it('the copy of an added folder is reached too', () => {
    const project = path.join(home, 'project');
    mkdirSync(project, { recursive: true });
    expect(locateToolFile(project, [own], path.join(own, 'src', 'a.ts'))).not.toBeNull();
    expect(locateToolFile(project, [path.join(projects, 'demo-1a2b')], path.join(own, 'src', 'a.ts'))).toBeNull();
  });

  it.runIf(process.platform === 'darwin')('a command writes in the copy, not in its steering files, and nowhere else in the state folder', () => {
    const profile = buildSeatbeltProfile({ root: own, network: true, home, tmp: [], protectProject: true });
    const write = (file: string) => {
      spawnSync('/usr/bin/sandbox-exec', ['-p', profile, '/bin/sh', '-c', 'echo x > "$0"', file]);
      return existsSync(file);
    };
    expect(write(path.join(own, 'src', 'a.ts'))).toBe(true);
    expect(write(path.join(own, 'AGENTS.md'))).toBe(false);
    for (const file of closed) expect(write(file), file).toBe(false);
  });

  it('on Linux the copy is mounted for writing after the closed state folder, and its steering files after that', () => {
    const agents = path.join(own, 'AGENTS.md');
    spawnSync('/usr/bin/touch', [agents]);
    const args = buildBwrapArgs({ root: own, network: true, home, tmp: [], protectProject: true, stateDirs: which === 'CODOPTIC_STATE_DIR' ? [projects] : [] }, '/bin/true', []);
    const at = (kind: string, file: string) => args.findLastIndex((arg, index) => arg === kind && args[index + 1] === file);
    const state = which === 'CODOPTIC_STATE_DIR' ? projects : path.join(home, '.codoptic');
    expect(at('--ro-bind', state)).toBeGreaterThan(-1);
    expect(at('--bind', own)).toBeGreaterThan(at('--ro-bind', state));
    expect(at('--ro-bind', agents)).toBeGreaterThan(at('--bind', own));
  });

  it('on Linux a read-only run mounts its copy read-only last', () => {
    const args = buildBwrapArgs({ root: own, network: true, home, tmp: [], protectProject: true, readOnlyProject: true, stateDirs: which === 'CODOPTIC_STATE_DIR' ? [projects] : [] }, '/bin/true', []);
    const at = (kind: string) => args.findLastIndex((arg, index) => arg === kind && args[index + 1] === own);
    expect(at('--ro-bind')).toBeGreaterThan(at('--bind'));
  });
});

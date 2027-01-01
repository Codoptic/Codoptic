import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { locateToolFile } from '../repoMap';

/** The edit tools resolve every path through locateToolFile, so a refused place here is a refused edit. */
describe('the edit tools refuse the state folder set by CODOPTIC_STATE_DIR (the improve measures live there)', () => {
  const saved = process.env.CODOPTIC_STATE_DIR;
  let base: string;
  let project: string;
  let state: string;

  beforeEach(async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'state-writes-'));
    project = path.join(base, 'project');
    state = path.join(base, 'codoptic-state');
    await mkdir(path.join(project, 'src'), { recursive: true });
    await mkdir(path.join(state, 'improve'), { recursive: true });
    process.env.CODOPTIC_STATE_DIR = state;
  });

  afterEach(async () => {
    if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
    else process.env.CODOPTIC_STATE_DIR = saved;
    await rm(base, { recursive: true, force: true });
  });

  it('refuses an absolute path into the state folder, even when the folder was added with /add-dir', () => {
    expect(locateToolFile(project, [], path.join(state, 'improve', 'frozen', 'measure.sh'))).toBeNull();
    expect(locateToolFile(project, [base], path.join(state, 'improve', 'state.json'))).toBeNull();
  });

  it('refuses a relative path into a state folder that sits inside the project', () => {
    const inside = path.join(project, '.state');
    process.env.CODOPTIC_STATE_DIR = inside;
    expect(locateToolFile(project, [], '.state/improve/state.json')).toBeNull();
  });

  it('still accepts the project and an added folder that is not the state folder', async () => {
    const extra = path.join(base, 'notes');
    await mkdir(extra, { recursive: true });
    expect(locateToolFile(project, [extra], 'src/app.ts')).not.toBeNull();
    expect(locateToolFile(project, [extra], path.join(extra, 'a.md'))).not.toBeNull();
  });
});

import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildSample } from '../../samples/build';
import { app } from '../../samples/app';
import { applyChange, createDesign } from '../../store';
import { sendPack, stagePack } from '../stage';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-handoff-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

async function designWithScreens(): Promise<string> {
  const sample = buildSample(app);
  const made = await createDesign({ title: 'Tidewater app' });
  const saved = await applyChange(made.id, { base: made.revision, by: 'person', ops: [...sample.design.pages.map((page) => ({ op: 'page.put', page })), ...sample.design.boards.map((board) => ({ op: 'board.add', board }))] as never, label: 'Add', requestId: `hand-${made.id}` });
  if (!saved.ok) throw new Error('setup failed');
  return made.id;
}

describe('the hand-off to Code', () => {
  it('stages the boards, tokens and brief, and writes nothing into any project', async () => {
    const id = await designWithScreens();
    const staged = await stagePack(id, undefined);
    expect(staged).toMatchObject({ stamp: expect.stringMatching(/^\d{8}T\d{6}Z$/) });
    if ('error' in staged) throw new Error(staged.error);
    expect(staged.files).toEqual(expect.arrayContaining(['tokens.css', 'BRIEF.md', expect.stringMatching(/^boards\/.+\.html$/)]));
    expect(staged.brief).toContain('Nothing here starts a run');
    expect(staged.brief).toContain('[PLACEHOLDER]');
    const board = await readFile(path.join(root, 'designs', id, 'handoff', staged.stamp, 'boards', staged.files.find((f) => f.startsWith('boards/'))!.slice(7)), 'utf8');
    expect(board).toContain('data-board=');
    expect(board).toContain("connect-src 'none'");
  });

  it('copies a staged package into a project folder under codesign-handoff, and only then', async () => {
    const id = await designWithScreens();
    const staged = await stagePack(id, ['b1']);
    if ('error' in staged) throw new Error(staged.error);
    const project = await mkdtemp(path.join(os.tmpdir(), 'project-'));
    expect(await readdir(project)).toEqual([]);
    const sent = await sendPack(id, staged.stamp, project);
    expect(sent).toMatchObject({ files: expect.any(Number) });
    const brief = await readFile(path.join(project, 'codesign-handoff', id, staged.stamp, 'BRIEF.md'), 'utf8');
    expect(brief).toContain('Hand-off');
    await rm(project, { recursive: true, force: true });
  });

  it('refuses a relative project path, a path with "..", and a folder that does not exist', async () => {
    const id = await designWithScreens();
    const staged = await stagePack(id, ['b1']);
    if ('error' in staged) throw new Error(staged.error);
    expect(await sendPack(id, staged.stamp, 'relative/project')).toEqual({ error: expect.stringMatching(/absolute/) });
    // A raw string: path.join would resolve the ".." away before the check sees it.
    expect(await sendPack(id, staged.stamp, `${os.tmpdir()}/../x`)).toEqual({ error: expect.stringMatching(/no "\.\."/) });
    expect(await sendPack(id, staged.stamp, path.join(root, 'no-such-folder'))).toEqual({ error: 'The project folder does not exist.' });
  });

  it('refuses a stamp this design did not make, so nothing is copied from elsewhere', async () => {
    const id = await designWithScreens();
    const project = await mkdtemp(path.join(os.tmpdir(), 'project-'));
    expect(await sendPack(id, '../../../etc', project)).toEqual({ error: 'That hand-off is not one this design made.' });
    await rm(project, { recursive: true, force: true });
  });

  it('will not write over a link in the project', async () => {
    const id = await designWithScreens();
    const staged = await stagePack(id, ['b1']);
    if ('error' in staged) throw new Error(staged.error);
    const project = await mkdtemp(path.join(os.tmpdir(), 'project-'));
    const target = path.join(project, 'codesign-handoff', id, staged.stamp);
    await mkdir(target, { recursive: true });
    const elsewhere = path.join(project, 'elsewhere.txt');
    await writeFile(elsewhere, 'keep me');
    await symlink(elsewhere, path.join(target, 'tokens.css'));
    expect(await sendPack(id, staged.stamp, project)).toEqual({ error: 'tokens.css is a link in the project, so it was not written.' });
    expect(await readFile(elsewhere, 'utf8')).toBe('keep me');
    await rm(project, { recursive: true, force: true });
  });

  it('refuses a link in the codesign-handoff folder, the design folder or the hand-off folder itself', async () => {
    const id = await designWithScreens();
    const staged = await stagePack(id, ['b1']);
    if ('error' in staged) throw new Error(staged.error);
    const elsewhere = await mkdtemp(path.join(os.tmpdir(), 'elsewhere-'));
    const levels = [['codesign-handoff'], ['codesign-handoff', id], ['codesign-handoff', id, staged.stamp]];
    for (const level of levels) {
      const project = await mkdtemp(path.join(os.tmpdir(), 'project-link-'));
      await mkdir(path.join(project, ...level.slice(0, -1)), { recursive: true });
      await symlink(elsewhere, path.join(project, ...level));
      const res = await sendPack(id, staged.stamp, project);
      expect(res).toEqual({ error: expect.stringMatching(/is a link in the project/) });
      expect(await readdir(elsewhere)).toEqual([]);
      await rm(project, { recursive: true, force: true });
    }
    await rm(elsewhere, { recursive: true, force: true });
  });
});

// @vitest-environment node
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { changeProject, createProject, readProject, redoChange, undoChange } from '../store';

let state: string;
const before = process.env.CODOPTIC_STATE_DIR;
beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'empty-shot-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(() => {
  if (before === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = before;
  rmSync(state, { recursive: true, force: true });
});

const ops = [{ op: 'add_shot', shot: { id: 'new1', name: 'New shot' } }];

it('"Add a shot" adds one for a person, and Undo and Redo work on it', async () => {
  const film = await createProject({ idea: 'A bakery' });
  const added = await changeProject(film.id, { rev: film.rev, requestId: 'r1', by: 'person', ops });
  expect(added).toMatchObject({ ok: true });
  expect((await readProject(film.id))!.shots.map((shot) => shot.name)).toEqual(['New shot']);
  expect(await undoChange(film.id, 'person', 'r2')).toMatchObject({ ok: true });
  expect((await readProject(film.id))!.shots).toEqual([]);
  expect(await redoChange(film.id, 'person', 'r3')).toMatchObject({ ok: true });
  expect((await readProject(film.id))!.shots).toHaveLength(1);
});

it('the agent still has to say what a new shot shows or says', async () => {
  const film = await createProject({ idea: 'A bakery' });
  const added = await changeProject(film.id, { rev: film.rev, requestId: 'r1', by: 'agent', ops });
  expect(added).toMatchObject({ ok: false, error: 'Give the new shot a picture or a line to say.' });
});

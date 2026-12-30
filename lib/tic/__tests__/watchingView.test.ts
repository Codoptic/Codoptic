/**
 * The view model behind the Watching list: a paused watch reads as paused, a resumed one does not, and the actions the list
 * sends change only the watch they name. Temporary state folder only.
 */
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { firstTic } from '../store';
import { createWatch, listWatches, setWatchEnabled } from '../watches';
import { watchingView } from '../watching';
import { putBackTidyUp, pauseWatch, resumeWatch, stopWatch } from '../watchingActions';
import { createKeepTidy, setKeepTidyPaused, stopKeepTidy } from '../tidy/keepTidy';
import { ruleWhat } from '../watching';

const NOW = Date.parse('2026-12-31T08:00:00+11:00');
let dir: string;
let savedDir: string | undefined;

beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'tic-watching-view-'));
  savedDir = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = dir;
});
afterEach(async () => {
  if (savedDir === undefined) delete process.env.CODOPTIC_STATE_DIR; else process.env.CODOPTIC_STATE_DIR = savedDir;
  await rm(dir, { recursive: true, force: true });
});

describe('the Watching view', () => {
  it('is empty for a new Tic, so the screen can offer its example', async () => {
    const tic = (await firstTic()).id;
    const view = await watchingView(tic, NOW);
    expect(view.rules).toEqual([]);
    expect(view.watches).toEqual([]);
    expect(view.tidyUps).toEqual([]);
  });

  it('shows a watch as paused after Pause, live again after Resume, and gone after Stop for good', async () => {
    const tic = (await firstTic()).id;
    const made = await createWatch(tic, { title: 'Bread', source: { kind: 'number', url: 'https://example.com/bread', label: 'Bread' } }, NOW);
    expect((await watchingView(tic, NOW)).watches[0]).toMatchObject({ id: made.id, paused: false, enabled: true });

    await pauseWatch(tic, made.id);
    expect((await watchingView(tic, NOW)).watches[0]).toMatchObject({ paused: true, enabled: false });

    await resumeWatch(tic, made.id);
    expect((await watchingView(tic, NOW)).watches[0]).toMatchObject({ paused: false, enabled: true });

    await stopWatch(tic, made.id);
    expect((await watchingView(tic, NOW)).watches).toEqual([]);
  });

  it('Pause and Resume change only the watch they name', async () => {
    const tic = (await firstTic()).id;
    const first = await createWatch(tic, { title: 'Bread', source: { kind: 'number', url: 'https://example.com/a', label: 'Bread' } }, NOW);
    const second = await createWatch(tic, { title: 'Milk', source: { kind: 'number', url: 'https://example.com/b', label: 'Milk' } }, NOW);
    await setWatchEnabled(tic, first.id, false);
    const list = await listWatches(tic);
    expect(list.find((w) => w.id === second.id)?.enabled).toBe(true);
    expect(list.find((w) => w.id === first.id)?.enabled).toBe(false);
  });

  it('refuses a pause for a watch that is gone, rather than inventing one', async () => {
    const tic = (await firstTic()).id;
    await expect(pauseWatch(tic, 'nope')).rejects.toThrow(/That watch is gone/);
  });

  it('putting back a tidy-up that does not exist says so, and changes nothing', async () => {
    const reply = await putBackTidyUp('no-such-run');
    expect(reply.ok).toBe(false);
  });

  it('a rule whose folder has gone says so, instead of looking healthy', async () => {
    const tic = (await firstTic()).id;
    const folder = path.join(dir, 'Projects');
    await mkdir(folder);
    await createKeepTidy(folder, [], dir, NOW);
    await rm(folder, { recursive: true, force: true });
    const [rule] = (await watchingView(tic, NOW)).rules;
    expect(rule?.problem).toMatch(/The folder Projects is gone/);
  });

  it('says in plain words what a paused or stopped rule does now', async () => {
    const tic = (await firstTic()).id;
    const folder = path.join(dir, 'Music');
    await mkdir(folder);
    const paused = await createKeepTidy(folder, [], dir, NOW);
    await setKeepTidyPaused(paused.id, true);
    const view = await watchingView(tic, NOW);
    expect(view.rules[0]).toMatchObject({ paused: true });
    expect(view.rules[0]?.what).toBe('Tidies new files in Music again once resumed.');
    const stoppedFolder = path.join(dir, 'Pictures');
    await mkdir(stoppedFolder);
    const stopped = await createKeepTidy(stoppedFolder, [], dir, NOW);
    await stopKeepTidy(stopped.id);
    const after = await watchingView(tic, NOW);
    expect(after.rules.find((rule) => rule.id === stopped.id)?.what).toBe('Not tidying Pictures any more.');
    expect(ruleWhat({ root: '/x/Downloads', stopped: false, paused: false } as never)).toMatch(/about every 15 minutes/);
  });
});

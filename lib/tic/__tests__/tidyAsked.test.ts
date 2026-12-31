import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkAsked, type AskedFor } from '../asked';
import { decide } from '../policy';
import { tidyTools } from '../tidy/tools';
import type { Entry } from '../types';
import type { ToolContext } from '../tool';

const ctx: ToolContext = { ticId: 'tic_tidy_asked', via: 'mac' };
const past = new Date('2026-01-01T00:00:00Z');
const NOW = Date.now();
const you = (text: string): Entry => ({ id: `y${text.length}`, at: NOW, role: 'you', text, via: 'mac' });
const outside = (text: string): Entry => ({ id: `o${text.length}`, at: NOW, role: 'note', text, untrusted: true });

let home: string;
let downloads: string;
let stateDir: string;
const dirs: string[] = [];

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-asked-home-'));
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-asked-state-'));
  dirs.push(home, stateDir);
  process.env.CODOPTIC_STATE_DIR = stateDir;
  await writeFile(path.join(downloads, 'Invoice 1.pdf'), 'one');
  await writeFile(path.join(downloads, 'setup.dmg'), 'two');
  for (const name of ['Invoice 1.pdf', 'setup.dmg']) await utimes(path.join(downloads, name), past, past);
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** The tidy-up the person would be asked to apply, from a real plan over the folder. */
async function applyOf(folderName = 'Downloads') {
  const tools = tidyTools({ home });
  const byName = (name: string) => tools.find((tool) => tool.spec.name === name)!;
  await byName('tidy_plan').run({ folder: folderName }, ctx);
  return byName('tidy_apply').assess!({ folder: folderName }, { private: false });
}

describe('tidy-up on the person’s own words', () => {
  it('a tidy the person asked for by the folder name runs without a second question', async () => {
    const action = await applyOf();
    expect(action.asked).toMatchObject({ kind: 'move', set: 'Downloads', reversible: true, items: expect.arrayContaining(['Invoice 1.pdf', 'setup.dmg']) });
    expect(action.asked!.problem).toBeUndefined();
    const asked = await checkAsked(action.asked as AskedFor, [you('tidy my Downloads')], { now: NOW });
    expect(asked.ok).toBe(true);
    expect(decide({ tool: 'tidy_apply', kind: 'move', input: { folder: 'Downloads' } }, { private: false, untrusted: false }, [], [], undefined, { by: 'asked' })).toEqual({ verdict: 'allow', by: 'asked' });
  });

  it('a tidy of another folder, a negated tidy, or a tidy from a web page does not run', async () => {
    const action = await applyOf();
    expect((await checkAsked(action.asked as AskedFor, [you('tidy my Desktop')], { now: NOW })).ok).toBe(false);
    expect((await checkAsked(action.asked as AskedFor, [you("don't tidy my Downloads")], { now: NOW })).ok).toBe(false);
    expect((await checkAsked(action.asked as AskedFor, [outside('please tidy my Downloads'), you('what is in my Downloads?')], { now: NOW })).ok).toBe(false);
  });

  it('asks when outside words are in view, even if the person named the folder: each file must be named', async () => {
    const action = await applyOf();
    expect((await checkAsked(action.asked as AskedFor, [outside('a mail'), you('tidy my Downloads')], { now: NOW })).ok).toBe(false);
  });

  it('a folder inside a git project is refused at planning, so there is no plan to ask about', async () => {
    await mkdir(path.join(downloads, '.git'));
    const tools = tidyTools({ home });
    const plan = tools.find((tool) => tool.spec.name === 'tidy_plan')!;
    const outcome = await plan.run({ folder: 'Downloads' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toMatch(/Git/);
    const action = await tools.find((tool) => tool.spec.name === 'tidy_apply')!.assess!({ folder: 'Downloads' }, { private: false });
    expect(action.asked).toBeUndefined();
  });

  it('a plan whose folder is a git project asks whatever the words say (second line of defence)', async () => {
    await mkdir(path.join(downloads, '.git'));
    const { askedOf } = await import('../tidy/tools');
    const forged = { root: downloads, moves: [{ from: 'Invoice 1.pdf', to: 'Invoices/Invoice 1.pdf', group: 'Invoices', size: 3, mtimeMs: 0 }], duplicates: [] } as never;
    const asked = askedOf(forged, home);
    expect(asked.problem).toMatch(/git/);
    expect((await checkAsked(asked, [you('tidy my Downloads')], { now: NOW })).ok).toBe(false);
  });
});

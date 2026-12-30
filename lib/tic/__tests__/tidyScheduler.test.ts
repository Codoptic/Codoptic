import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetPauseForTests, setPaused } from '@/lib/code-space/runtime/pauseSwitch';
import { createKeepTidy } from '../tidy/keepTidy';
import { liveWatchDeps, startWatchScheduler } from '../watches';
import { readThread, ticFolder } from '../store';

const TIC = 'tic_sched01';
const past = new Date('2026-01-01T00:00:00Z');
const dirs: string[] = [];
let home: string;
let downloads: string;
let state: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-sched-home-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'tic-sched-state-'));
  dirs.push(home, state);
  process.env.CODOPTIC_STATE_DIR = state;
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  await writeFile(path.join(downloads, 'old.pdf'), 'old');
  await utimes(path.join(downloads, 'old.pdf'), past, past);
  await createKeepTidy(downloads, [], home, Date.now());
  await writeFile(path.join(downloads, 'new-invoice.pdf'), 'new');
  await utimes(path.join(downloads, 'new-invoice.pdf'), past, past);
  // One Tic exists, so its paused and quiet settings are read by the scheduler.
  await mkdir(ticFolder(TIC), { recursive: true });
  await writeFile(path.join(state, 'tic', 'tics.json'), JSON.stringify([{ id: TIC, name: 'Tic', colour: 'blue', about: '', createdAt: 1 }]));
  // The default quiet span is 21:00 to 07:00, so it is switched off here; the quiet-hours test sets its own.
  await writeFile(path.join(ticFolder(TIC), 'settings.json'), JSON.stringify({ quiet: null }));
});
afterEach(async () => {
  resetPauseForTests();
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** Runs the real scheduler once (it checks straight away) and waits for the keep-tidy step to finish. */
async function passOfScheduler(): Promise<void> {
  const stop = startWatchScheduler(liveWatchDeps(async () => undefined, { home }));
  await new Promise((resolve) => setTimeout(resolve, 1500));
  stop();
}

const sorted = async () => (await readdir(path.join(downloads, 'Invoices and receipts')).catch(() => [] as string[]));

describe('keep it tidy on the scheduler', () => {
  it('sorts the new file on a scheduler pass, and says so once in the Tic chat', async () => {
    await passOfScheduler();
    expect(await sorted()).toEqual(['new-invoice.pdf']);
    const notes = (await readThread(TIC)).filter((entry) => entry.text.includes('Tidied 1 new files'));
    expect(notes).toHaveLength(1);
  });

  it('does nothing while Codoptic is paused, and sorts on the first pass after the pause', async () => {
    setPaused(true, Date.now());
    await passOfScheduler();
    expect(await sorted()).toEqual([]);
    setPaused(false, Date.now());
    await passOfScheduler();
    expect(await sorted()).toEqual(['new-invoice.pdf']);
  });

  it('does nothing in quiet hours, and waits for them to end', async () => {
    const hour = new Date();
    const at = (offset: number) => {
      const when = new Date(hour.getTime() + offset * 3_600_000);
      return `${String(when.getHours()).padStart(2, '0')}:${String(when.getMinutes()).padStart(2, '0')}`;
    };
    await writeFile(path.join(ticFolder(TIC), 'settings.json'), JSON.stringify({ quiet: { from: at(-1), to: at(1) } }));
    await passOfScheduler();
    expect(await sorted()).toEqual([]);
    await writeFile(path.join(ticFolder(TIC), 'settings.json'), JSON.stringify({ quiet: null }));
    await passOfScheduler();
    expect(await sorted()).toEqual(['new-invoice.pdf']);
  });

  it('does not reach into another folder, even when a new file lands next to it', async () => {
    const other = path.join(home, 'Other');
    await mkdir(other);
    await writeFile(path.join(other, 'elsewhere.pdf'), 'x');
    await passOfScheduler();
    expect(await readdir(other)).toEqual(['elsewhere.pdf']);
  });
});

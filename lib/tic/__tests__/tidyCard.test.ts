import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { telegramMessage } from '@/lib/outbound/telegram';
import { slackText } from '@/lib/outbound/slack';
import { tidyTools } from '../tidy/tools';

const past = new Date('2026-01-01T00:00:00Z');
const dirs: string[] = [];
let home: string;
let downloads: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-card-home-'));
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-card-state-'));
  dirs.push(home, state);
  process.env.CODOPTIC_STATE_DIR = state;
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  for (const name of ['Invoice 1.pdf', 'setup.dmg']) {
    await writeFile(path.join(downloads, name), name);
    await utimes(path.join(downloads, name), past, past);
  }
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const tool = (name: string) => tidyTools({ home }).find((item) => item.spec.name === name)!;
const ctx = { ticId: 'tic_card', via: 'phone' as const };

describe('the Put it back card', () => {
  it('shows the count moved, what was left and why, and offers Put it back', async () => {
    const planned = await tool('tidy_plan').run({ folder: 'Downloads' }, ctx);
    const id = /Plan ([0-9a-f]{8})/.exec(planned.text)?.[1] ?? '';
    // A file changes between the plan and the yes: it must be named, not moved.
    await writeFile(path.join(downloads, 'setup.dmg'), 'changed after the plan, and longer');
    const applied = await tool('tidy_apply').run({ plan: id }, ctx);
    expect(applied.text).toMatch(/\*\*Tidied 1 file in Downloads\.\*\*/);
    expect(applied.text).toMatch(/"setup\.dmg": Changed since the plan/);
    expect(applied.text).toMatch(/Reply \*\*Put it back\*\* to undo this for 30 days/);
    expect(applied.choices?.options).toEqual(['Put it back']);
  });

  it('reads the same in Telegram and Slack, through the outbound renderers', async () => {
    const planned = await tool('tidy_plan').run({ folder: 'Downloads' }, ctx);
    const id = /Plan ([0-9a-f]{8})/.exec(planned.text)?.[1] ?? '';
    const applied = await tool('tidy_apply').run({ plan: id }, ctx);
    const telegram = telegramMessage(applied.text);
    expect(telegram.text).toContain('Tidied 2 files in Downloads.');
    expect(telegram.entities.some((entity) => entity.type === 'bold')).toBe(true);
    expect(telegram.text).toContain('Put it back');
    expect(slackText(applied.text)).toContain('Put it back');
  });
});

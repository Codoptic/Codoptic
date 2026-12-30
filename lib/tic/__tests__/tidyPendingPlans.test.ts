/**
 * Which plan "Tidy up" applies. Each folder keeps its latest plan, the button names the folder, and a Tidy up that names no folder
 * moves nothing when more than one plan waits. Two chats at once and a watch run in between never change another folder's plan.
 * Made-up files in temporary folders only.
 */
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyPlan, type ApplyHooks } from '../tidy/apply';
import { createKeepTidy, runKeepTidyDue } from '../tidy/keepTidy';
import { tidyTools } from '../tidy/tools';
import type { TicTool, ToolContext, ToolOutcome } from '../tool';

const ctx: ToolContext = { ticId: 'tic_pending', via: 'phone' };
const past = new Date('2026-01-01T00:00:00Z');
const dirs: string[] = [];
let home: string;
let downloads: string;
let desktop: string;

const tool = (name: string): TicTool => tidyTools({ home }).find((item) => item.spec.name === name)!;
const plan = (folder: string, input: Record<string, unknown> = {}): Promise<ToolOutcome> => tool('tidy_plan').run({ folder, ...input }, ctx);
const apply = (input: Record<string, unknown>): Promise<ToolOutcome> => tool('tidy_apply').run(input, ctx);
const exists = (file: string) => readdir(path.dirname(file)).then((names) => names.includes(path.basename(file)), () => false);

async function seed(dir: string, names: string[], bytes = 'x'): Promise<void> {
  await mkdir(dir, { recursive: true });
  for (const name of names) {
    await writeFile(path.join(dir, name), `${bytes}-${name}`);
    await utimes(path.join(dir, name), past, past);
  }
}

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-pending-home-'));
  dirs.push(home);
  downloads = path.join(home, 'Downloads');
  desktop = path.join(home, 'Desktop');
  await seed(downloads, ['Invoice 1.pdf', 'setup.dmg']);
  await seed(desktop, ['Screenshot 1.png', 'Notes.txt']);
  const state = await mkdtemp(path.join(os.tmpdir(), 'tic-pending-state-'));
  dirs.push(state);
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('Tidy up applies the plan for the folder the button names', () => {
  it('an old Tidy up for Downloads tidies Downloads, not the Desktop plan made after it', async () => {
    await plan('Downloads');
    await plan('Desktop');

    const applied = await apply({ folder: 'Downloads' });

    expect(applied.text).toMatch(/Tidied 2 files in Downloads/);
    expect(await exists(path.join(downloads, 'Invoice 1.pdf'))).toBe(false);
    expect(await exists(path.join(desktop, 'Screenshot 1.png'))).toBe(true);
    expect(await exists(path.join(desktop, 'Notes.txt'))).toBe(true);
  });

  it('a Tidy up for the Desktop applies the Desktop plan, and leaves Downloads for its own button', async () => {
    await plan('Downloads');
    await plan('Desktop');

    await apply({ folder: 'Desktop' });

    expect(await exists(path.join(downloads, 'setup.dmg'))).toBe(true);
    const later = await apply({ folder: 'Downloads' });
    expect(later.text).toMatch(/Tidied 2 files in Downloads/);
  });

  it('with no folder named and two plans waiting, moves nothing and asks which one', async () => {
    await plan('Downloads');
    await plan('Desktop');

    const asked = await apply({});

    expect(asked.failed).toBeFalsy();
    expect(asked.text).toMatch(/Say which one/);
    expect(asked.choices).toEqual({ options: ['Tidy up Downloads', 'Tidy up Desktop'], multi: false });
    expect(await exists(path.join(downloads, 'Invoice 1.pdf'))).toBe(true);
    expect(await exists(path.join(desktop, 'Screenshot 1.png'))).toBe(true);
  });

  it('the plan the person says yes to ends with its closing sentence on a line of its own, not inside the last bullet', async () => {
    const made = await plan('Desktop');
    const closing = made.text.indexOf('Nothing is deleted or overwritten.');
    expect(closing).toBeGreaterThan(0);
    // The line before the closing sentence is blank, so Markdown does not read it as the last bullet's text.
    expect(made.text.slice(0, closing).endsWith('\n\n')).toBe(true);
  });

  it('with no folder named and one plan waiting, applies that plan', async () => {
    await plan('Desktop');
    const applied = await apply({});
    expect(applied.text).toMatch(/Tidied 2 files in Desktop/);
  });

  it('a newer plan for the same folder replaces the older one, and says so', async () => {
    await plan('Downloads');
    const replaced = await plan('Downloads');

    expect(replaced.text).toMatch(/replaces the earlier plan for Downloads/);
    expect(replaced.choices).toEqual({ options: ['Tidy up Downloads', 'Change something'], multi: false });
    const applied = await apply({ folder: 'Downloads' });
    expect(applied.text).toMatch(/Tidied 2 files in Downloads/);
  });

  it('pressing Tidy up Downloads a second time does nothing', async () => {
    await plan('Downloads');
    await apply({ folder: 'Downloads' });
    const again = await apply({ folder: 'Downloads' });
    expect(again.text).toMatch(/already done, so nothing was moved/);
    expect(await exists(path.join(downloads, 'setup.dmg'))).toBe(false);
  });

  it('two chats pressing Tidy up Downloads at once move the files once', async () => {
    await plan('Downloads');
    const [first, second] = await Promise.all([apply({ folder: 'Downloads' }), apply({ folder: 'Downloads' })]);
    const tidied = [first, second].filter((outcome) => /^\*\*Tidied/.test(outcome.text));
    expect(tidied).toHaveLength(1);
    expect(await exists(path.join(downloads, 'Invoice 1.pdf'))).toBe(false);
    const other = first === tidied[0] ? second : first;
    expect(other.text).toMatch(/already done|already applied|is being applied/i);
  });

  it('a plan a keep-tidy watch makes in between does not replace the plan the person said yes to', async () => {
    await plan('Downloads');
    await createKeepTidy(downloads, [], home, Date.now());
    await writeFile(path.join(downloads, 'New Arrival.txt'), 'new');
    const watched = await runKeepTidyDue(home, Date.now() + 60 * 60_000);
    expect(watched.join(' ')).toMatch(/Tidied 1 new files in Downloads/);

    const applied = await apply({ folder: 'Downloads' });

    expect(applied.text).toMatch(/Tidied 2 files in Downloads/);
  });

  it('a second folder with the same name is named with more of its path', async () => {
    const work = path.join(home, 'Work', 'Downloads');
    await seed(work, ['Brief.docx']);
    await plan('Downloads');
    await plan('Work/Downloads');

    const asked = await apply({});
    expect(asked.choices).toEqual({ options: ['Tidy up Downloads', 'Tidy up Work/Downloads'], multi: false });
    const applied = await apply({ folder: 'Work/Downloads' });
    expect(applied.text).toMatch(/Tidied 1 file in Downloads/);
    expect(await exists(path.join(work, 'Brief.docx'))).toBe(false);
    expect(await exists(path.join(downloads, 'setup.dmg'))).toBe(true);
  });

  it('Finish resumes a tidy-up that was cut off, by the folder name the restart message gives', async () => {
    await plan('Desktop');
    const planned = (await import('../tidy/journal')).indexedPlans;
    const [only] = (await planned()).filter((item) => !item.applied);
    // The run stops after its first move, as a restart would cut it off.
    const hooks: ApplyHooks = { beforeMove: async (index) => { if (index === 1) throw Object.assign(new Error('stopped'), { code: 'STOP' }); } };
    await expect(applyPlan(only!.entry.planId, hooks)).rejects.toThrow('stopped');
    const movedBefore = (await readdir(desktop)).length;

    const finished = await apply({ folder: 'Desktop' });

    expect(finished.failed).toBeFalsy();
    expect(finished.text).not.toMatch(/already done/);
    expect(finished.text).toMatch(/Tidied 1 file in Desktop|Tidied \d+ files? in Desktop/);
    expect(await readdir(desktop)).not.toEqual(expect.arrayContaining(['Screenshot 1.png', 'Notes.txt']));
    expect(movedBefore).toBeGreaterThan(0);
  });

  it('the tools a small model sees name the folder, and never a plan number', () => {
    const schema = tool('tidy_apply').spec.inputSchema as { properties: Record<string, unknown> };
    expect(Object.keys(schema.properties)).toEqual(['folder']);
  });
});

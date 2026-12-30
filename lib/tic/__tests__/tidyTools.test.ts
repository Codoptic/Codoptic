import { lastPlanId } from '../tidy/journal';
import { mkdir, mkdtemp, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decide, type Action } from '../policy';
import { tidyTools } from '../tidy/tools';
import type { TicTool, ToolContext } from '../tool';

const ctx: ToolContext = { ticId: 'tic_test', via: 'phone' };
const facts = { private: false, untrusted: false };
const past = new Date('2026-01-01T00:00:00Z');

let home: string;
let downloads: string;
let stateDir: string;
const dirs: string[] = [];

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-tools-home-'));
  downloads = path.join(home, 'Downloads');
  await mkdir(downloads);
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-tidy-tools-state-'));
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

const byName = (name: string, tools = tidyTools({ home })): TicTool => {
  const found = tools.find((tool) => tool.spec.name === name);
  if (!found) throw new Error(`no tool ${name}`);
  return found;
};

describe('tidy tools', () => {
  it('lists the tidy tools with short names and small inputs', () => {
    const names = tidyTools({ home }).map((tool) => tool.spec.name).sort();
    expect(names).toEqual(['tidy_apply', 'tidy_keep_tidy', 'tidy_keep_tidy_stop', 'tidy_plan', 'tidy_undo']);
  });

  it('planning changes nothing and is allowed without asking, and its result is marked private', async () => {
    const tool = byName('tidy_plan');
    expect(decide({ tool: 'tidy_plan', kind: tool.describe({ folder: 'Downloads' }).kind, input: { folder: 'Downloads' } } as Action, facts).verdict).toBe('allow');
    const outcome = await tool.run({ folder: 'Downloads' }, ctx);
    expect(outcome.failed).toBeFalsy();
    expect(outcome.private).toBe(true);
    // The plan number is kept by Tic, not in the text the person reads.
    expect(outcome.text).not.toMatch(/Plan [0-9a-f]{8}/);
    expect(await lastPlanId()).toMatch(/^[0-9a-f]{8}$/);
    expect(outcome.text).toContain('Invoices and receipts');
  });

  it('refuses the home folder as a whole, and says so', async () => {
    const outcome = await byName('tidy_plan').run({ folder: home }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toMatch(/whole home folder/);
  });

  it('asks for one yes on the whole plan, and no rule of the person\'s can lift it', async () => {
    const tool = byName('tidy_apply');
    const action = await tool.assess!({ plan: 'abcdef12' }, { private: false });
    expect(action.kind).toBe('move');
    const verdict = decide({ tool: 'tidy_apply', kind: 'move', input: { plan: 'abcdef12' } }, facts, [], [{ scope: { tool: 'tidy_apply' }, effect: 'allow' } as never]);
    expect(verdict.verdict).toBe('ask');
    const kindRule = decide({ tool: 'tidy_apply', kind: 'move', input: { plan: 'abcdef12' } }, facts, [], [{ scope: { kind: 'move' }, effect: 'allow' } as never]);
    expect(kindRule.verdict).toBe('ask');
  });

  it('shows the plan, with counts and examples, before the yes', async () => {
    await byName('tidy_plan').run({ folder: 'Downloads' }, ctx);
    const id = (await lastPlanId()) ?? '';
    const apply = byName('tidy_apply');
    const action = await apply.assess!({ plan: id }, { private: true });
    expect(action.preview).toMatch(/2 to move/);
    const detail = await apply.detail!({ plan: id });
    expect(detail).toContain('Invoice 1.pdf');
    expect(detail).toContain('setup.dmg');
  });

  it('applies the approved plan and names what it could not move', async () => {
    await byName('tidy_plan').run({ folder: 'Downloads' }, ctx);
    const id = (await lastPlanId()) ?? '';
    const applied = await byName('tidy_apply').run({ plan: id }, ctx);
    expect(applied.failed).toBeFalsy();
    expect(applied.text).toMatch(/Tidied 2 files in Downloads/);
    expect(applied.private).toBe(true);
  });

  it('refuses a plan id it does not know', async () => {
    const outcome = await byName('tidy_apply').run({ plan: 'deadbeef' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toMatch(/No tidy plan/);
  });

  it('undoes the last tidy-up, and says when there is nothing to undo', async () => {
    const none = await byName('tidy_undo').run({}, ctx);
    expect(none.text).toMatch(/Nothing to put back/);
    await byName('tidy_plan').run({ folder: 'Downloads' }, ctx);
    const id = (await lastPlanId()) ?? '';
    await byName('tidy_apply').run({ plan: id }, ctx);
    const undone = await byName('tidy_undo').run({}, ctx);
    expect(undone.text).toMatch(/Put back 2/);
    expect(byName('tidy_undo').describe({}).kind).toBe('change');
  });
});

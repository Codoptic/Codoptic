import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { formatMissionBlock, clipGoal, loadMission, missionFile, updateMission } from '../missionStore';

// Long-horizon audit, group A (F1, F8): one durable mission record per mission, written through one queued atomic store.
// It holds what a compaction or a resume must not lose: the goal brief, decisions, rejections, blockers and the budget used.

let stateDir: string;
let root: string;
const env = process.env.CODOPTIC_STATE_DIR;

beforeEach(async () => {
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'mission-state-'));
  root = await mkdtemp(path.join(os.tmpdir(), 'mission-root-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});

afterEach(async () => {
  if (env === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = env;
  await rm(stateDir, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

describe('mission store', () => {
  it('creates a mission on first update and reads it back with its fields', async () => {
    await updateMission(root, 'sess-1', (m) => {
      m.goal = 'Build the parser';
      m.decisions.push('use the existing tokenizer');
    });
    const loaded = await loadMission(root, 'sess-1');
    expect(loaded?.goal).toBe('Build the parser');
    expect(loaded?.decisions).toEqual(['use the existing tokenizer']);
    expect(loaded?.seq).toBe(1);
  });

  it('keeps the file under the project state folder, not the repository', async () => {
    await updateMission(root, 'sess-1', (m) => { m.goal = 'g'; });
    expect(missionFile(root, 'sess-1').startsWith(stateDir)).toBe(true);
    expect(missionFile(root, 'sess-1').startsWith(root)).toBe(false);
    expect((await readdir(path.dirname(missionFile(root, 'sess-1')))).some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('a failed update does not block the next one (F8: no poisoned queue)', async () => {
    await updateMission(root, 'sess-1', (m) => { m.goal = 'first'; });
    await expect(updateMission(root, 'sess-1', () => { throw new Error('mutator failed'); })).rejects.toThrow('mutator failed');
    const next = await updateMission(root, 'sess-1', (m) => { m.decisions.push('after failure'); });
    expect(next.decisions).toEqual(['after failure']);
    expect(next.goal).toBe('first');
  });

  it('loses no update under concurrent writers in one process', async () => {
    await Promise.all(Array.from({ length: 60 }, (_, index) => updateMission(root, 'sess-1', (m) => { m.decisions.push(`d${index}`); })));
    const loaded = await loadMission(root, 'sess-1');
    expect(loaded?.decisions.length).toBe(60);
    expect(loaded?.seq).toBe(60);
  });

  it('recovers the previous generation, with the spent totals, when the mission file is corrupt (QA M1)', async () => {
    await updateMission(root, 'sess-1', (m) => { m.goal = 'g'; m.budget.spendUsd = 39.5; });
    await updateMission(root, 'sess-1', (m) => { m.decisions.push('d1'); });
    await writeFile(missionFile(root, 'sess-1'), '{"goal": "tru', 'utf8');
    const loaded = await loadMission(root, 'sess-1');
    // The budget used to reset to $0 here, which switched the whole-mission cap off.
    expect(loaded?.budget.spendUsd).toBe(39.5);
    expect(loaded?.goal).toBe('g');
    const names = await readdir(path.dirname(missionFile(root, 'sess-1')));
    expect(names.some((name) => name.startsWith('mission.json.corrupt-'))).toBe(true);
    // The recovered record is the live one again.
    expect((await loadMission(root, 'sess-1'))?.budget.spendUsd).toBe(39.5);
  });

  it('fails closed, and keeps the file, when the mission file and its previous generation are both unreadable (QA M1)', async () => {
    await updateMission(root, 'sess-2', (m) => { m.budget.spendUsd = 39.5; });
    await writeFile(missionFile(root, 'sess-2'), 'not json', 'utf8');
    await writeFile(`${missionFile(root, 'sess-2')}.prev`, 'also not json', 'utf8');
    await expect(loadMission(root, 'sess-2')).rejects.toThrow(/mission record.*unreadable|cannot be read/i);
    // Not quarantined: a later read must not find an empty slot and start from $0.
    await expect(loadMission(root, 'sess-2')).rejects.toThrow();
    await expect(updateMission(root, 'sess-2', () => undefined)).rejects.toThrow();
  });

  it('rejects an id that could escape the mission folder', async () => {
    await expect(updateMission(root, '../escape', () => undefined)).rejects.toThrow(/mission id/);
    for (const bad of ['', 'a/b', 'a\\b', '..', 'a\u0000b', 'tab\there', 'x'.repeat(257)]) {
      expect(() => missionFile(root, bad)).toThrow(/mission id/);
    }
  });

  // QA pass 3, QA-01: the browser names a session `session:<ms>:<rand>` (workspace/helpers.ts nowId). The colon failed
  // the folder-name check, so every browser prompt in a session stopped with "Invalid mission id" before the model call.
  it('accepts a browser session id with colons and keeps the raw id in the record (QA-01)', async () => {
    const browserId = 'session:1797732539295:4mdmv6';
    await updateMission(root, browserId, (m) => { m.goal = 'browser goal'; });
    const loaded = await loadMission(root, browserId);
    expect(loaded?.goal).toBe('browser goal');
    expect(loaded?.id).toBe(browserId);
    const file = missionFile(root, browserId);
    expect(file.startsWith(stateDir)).toBe(true);
    expect(path.basename(path.dirname(file))).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('gives two ids that differ only in punctuation two separate records (QA-01)', async () => {
    await updateMission(root, 'session:1:a', (m) => { m.goal = 'first'; });
    await updateMission(root, 'session_1_a', (m) => { m.goal = 'second'; });
    await updateMission(root, 'session.1.a', (m) => { m.goal = 'third'; });
    expect(new Set([missionFile(root, 'session:1:a'), missionFile(root, 'session_1_a'), missionFile(root, 'session.1.a')]).size).toBe(3);
    expect((await loadMission(root, 'session:1:a'))?.goal).toBe('first');
    expect((await loadMission(root, 'session_1_a'))?.goal).toBe('second');
    expect((await loadMission(root, 'session.1.a'))?.goal).toBe('third');
  });

  it('keeps the folder name of an id that was already safe, so existing records are still found (QA-01)', () => {
    expect(path.basename(path.dirname(missionFile(root, 'sess-1')))).toBe('sess-1');
  });

  it('clips a long brief keeping its head and its tail, and says so', () => {
    const brief = `REQUIREMENT-FIRST ${'x'.repeat(30_000)} REQUIREMENT-LAST`;
    const clipped = clipGoal(brief);
    expect(clipped.length).toBeLessThanOrEqual(20_000);
    expect(clipped).toContain('REQUIREMENT-FIRST');
    expect(clipped).toContain('REQUIREMENT-LAST');
    expect(clipped).toMatch(/clipped/);
  });

  it('formats a block that carries the goal, decisions, rejections, blockers and budget', async () => {
    const mission = await updateMission(root, 'sess-1', (m) => {
      m.goal = 'GOAL-7F3A keep tests/ untouched';
      m.decisions.push('parseRow returns frozen objects');
      m.rejections.push('run_command rm -rf dist');
      m.blockers.push('tests/parse.test.ts fails');
      m.budget = { turnsUsed: 12, spendUsd: 0.4, wallMsUsed: 90_000 };
    });
    const block = formatMissionBlock(mission, { turnsMax: 60, spendMaxUsd: 8, wallMsMax: 7_200_000 });
    expect(block).toContain('GOAL-7F3A');
    expect(block).toContain('parseRow returns frozen objects');
    expect(block).toContain('rm -rf dist');
    expect(block).toContain('tests/parse.test.ts fails');
    // The 60 is what one message may use, not a cap on the whole mission, so the block says so (QA M2).
    expect(block).toMatch(/turns 12 \(up to 60 in one message\)/);
    expect(block).not.toMatch(/turns 12 of 60/);
  });
});

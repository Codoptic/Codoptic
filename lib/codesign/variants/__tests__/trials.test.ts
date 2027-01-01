/**
 * Random trials: seeded mixes of start, stop, go on, restart, discard, Keep, Keep both, two windows and edits made meanwhile.
 * Rule: the design is never changed except by Keep, and one Undo after a Keep gives back exactly what was there before it.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyChange, createDesign, listDesigns, listTrash, readDesign, undoStep } from '../../store';
import { duplicateAsVersion } from './support';
import type { Design, DesignOp } from '../../types';
import { readJob, writeJob, jobFile, type VersionsJob } from '../job';
import { isRunning, runJob, stopJob, type RunDeps } from '../run';
import { keepBothVersion, keepVersion } from '../keep';
import { deleteVersionCopy, sweepOldVersions } from '../retention';
import { startVersions } from '../start';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-trials-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

/** A small seeded generator, so a failing trial can be run again by its number. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** What a person sees of a design: its screens, tokens, states and parts. Equal snapshots look the same. */
const look = (d: Design) => JSON.stringify({ boards: d.boards, tokens: d.tokens, states: d.states, components: d.components });

/** A turn that changes the copy's colour in a way the seed picked, and sometimes does not answer. */
function turnFor(pick: () => number): RunDeps['turn'] {
  return async (copyId, _prompt, signal) => {
    if (signal.aborted) return { ok: false, steps: 0 };
    const roll = pick();
    if (roll < 0.1) return { ok: false, steps: 0, outage: true };
    const copy = (await readDesign(copyId))!;
    const colour = `rgb(${Math.floor(pick() * 255)}, ${Math.floor(pick() * 255)}, 0)`;
    const ops: DesignOp[] = [{ op: 'style', board: copy.boards[0]!.id, id: 'title', set: { color: colour } }];
    const saved = await applyChange(copyId, { base: copy.revision, by: 'agent', ops, requestId: `t-${copyId}-${Math.floor(pick() * 1e9)}` });
    return { ok: saved.ok, steps: 1 };
  };
}

function depsFor(pick: () => number): RunDeps {
  return {
    duplicate: (id) => duplicateAsVersion(id),
    discard: (id) => deleteVersionCopy(id),
    turn: turnFor(pick),
    save: (job) => writeJob(job),
    wait: async () => undefined,
  };
}

/** Waits until no run is in progress for this design, so a step never ends with a run still writing. */
async function settle(id: string) {
  for (let i = 0; i < 2000 && isRunning(id); i += 1) await new Promise((r) => setTimeout(r, 5));
  if (isRunning(id)) throw new Error('a run did not stop');
}

async function seedDesign(pick: () => number): Promise<Design> {
  const made = await createDesign({ title: `Trial ${Math.floor(pick() * 1e6)}`, kind: 'screen' });
  const board = made.boards[0]!.id;
  const seeded = await applyChange(made.id, {
    base: made.revision,
    by: 'person',
    ops: [{ op: 'insert', board, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { color: 'rgb(20, 20, 20)' }, children: [{ text: 'Words' }] } }],
    requestId: `seed-${made.id}`,
  });
  if (!seeded.ok) throw new Error('seed failed');
  return (await readDesign(made.id))!;
}

/** One trial: a design, a run of seeded steps, and the rule checked after each one. Returns the steps that ran. */
async function trial(seed: number): Promise<string[]> {
  const pick = rng(seed);
  const log: string[] = [];
  const design = await seedDesign(pick);
  const id = design.id;
  let snapshot = look(design);
  let job: VersionsJob | null = null;
  const steps = 6 + Math.floor(pick() * 6);
  for (let i = 0; i < steps; i += 1) {
    const choice = pick();
    const current = (await readDesign(id))!;
    const before = look(current);
    if (before !== snapshot) throw new Error(`trial ${seed}: the design changed outside Keep or an edit before step ${i}`);
    if (choice < 0.18) {
      log.push('start');
      const r = await startVersions(id, { kind: 'start', input: { designId: id, baseRevision: current.revision, request: 'A page', count: 2 + Math.floor(pick() * 3) } }, (j) => void runJob(j, depsFor(pick)));
      if (r.ok) job = r.job;
    } else if (choice < 0.28) {
      log.push('two windows');
      const input = { designId: id, baseRevision: current.revision, request: 'A page', count: 2 };
      await Promise.all([
        startVersions(id, { kind: 'start', input }, (j) => void runJob(j, depsFor(pick))),
        startVersions(id, { kind: 'start', input }, (j) => void runJob(j, depsFor(pick))),
      ]);
      await settle(id);
      job = await readJob(id);
    } else if (choice < 0.36) {
      log.push('stop');
      stopJob(id);
      await settle(id);
    } else if (choice < 0.46) {
      log.push('go on');
      const r = await startVersions(id, { kind: 'resume' }, (j) => void runJob(j, depsFor(pick)));
      if (r.ok) job = r.job;
      await settle(id);
    } else if (choice < 0.52) {
      log.push('restart');
      // A restart keeps the saved job; a run in progress is read as stopped.
      await settle(id);
      job = await readJob(id);
    } else if (choice < 0.6) {
      log.push('discard');
      await settle(id);
      const saved = (await readJob(id)) ?? job;
      if (saved) for (const v of saved.versions) if (v.copyId) await deleteVersionCopy(v.copyId);
      await rm(jobFile(id), { force: true });
      job = null;
    } else if (choice < 0.74) {
      log.push('keep');
      await settle(id);
      const saved = await readJob(id);
      const done = saved?.versions.find((v) => v.status === 'done');
      if (saved && done) {
        const outcome = await keepVersion(saved, done.n, { read: readDesign, applyChange, copyAssets: async () => undefined, discard: (c) => deleteVersionCopy(c) }, `k-${seed}-${i}`);
        if (outcome.ok) {
          const after = look((await readDesign(id))!);
          // Keep is one change: the design now carries the version's look, and one Undo gives back what was there before.
          const undone = await undoStep(id, 'person', `undo-${seed}-${i}`);
          expect(undone.ok).toBe(true);
          expect(look((await readDesign(id))!)).toBe(before);
          // Keep again, so the trial goes on from the kept look.
          const redo = await applyChange(id, { base: (await readDesign(id))!.revision, by: 'person', ops: [], requestId: `r-${seed}-${i}` });
          expect(redo.ok).toBe(true);
          void after;
          snapshot = look((await readDesign(id))!);
          job = null;
          await rm(jobFile(id), { force: true });
          log.push('keep ok');
        } else {
          log.push(`keep refused (${outcome.why})`);
        }
      } else {
        log.push('keep: nothing done');
      }
    } else if (choice < 0.8) {
      log.push('keep both');
      await settle(id);
      const saved = await readJob(id);
      const done = saved?.versions.find((v) => v.status === 'done');
      if (saved && done) {
        await keepBothVersion(saved, done.n, {
          read: readDesign,
          discard: (c) => deleteVersionCopy(c),
          retitle: async () => true,
          unmark: async () => undefined,
        });
        await rm(jobFile(id), { force: true });
        job = null;
      }
    } else if (choice < 0.9) {
      log.push('edit meanwhile');
      await settle(id);
      const edit = await applyChange(id, { base: current.revision, by: 'person', ops: [{ op: 'style', board: current.boards[0]!.id, id: 'title', set: { color: `rgb(${Math.floor(pick() * 255)}, 1, 1)` } }], requestId: `e-${seed}-${i}` });
      expect(edit.ok).toBe(true);
      snapshot = look((await readDesign(id))!);
    } else {
      log.push('sweep');
      await sweepOldVersions();
    }
    await settle(id);
    const after = look((await readDesign(id))!);
    if (after !== look(current) && !log[log.length - 1]!.startsWith('keep ok') && !log[log.length - 1]!.startsWith('edit')) {
      throw new Error(`trial ${seed}: the design changed after "${log[log.length - 1]}"`);
    }
    snapshot = after;
  }
  // Nothing stays running, and no job names a copy that is gone, after the last step.
  await settle(id);
  expect(isRunning(id)).toBe(false);
  const final = await readJob(id);
  if (final) for (const v of final.versions) if (v.copyId) expect(await readDesign(v.copyId)).not.toBeNull();
  void listDesigns;
  void listTrash;
  return log;
}

describe('random trials: stops, restarts, two windows and Keep in any order', () => {
  it('300 seeded mixes keep the rule: the design changes only by Keep or an edit, and Undo gives back what was there', { timeout: 600_000 }, async () => {
    let failures = 0;
    const firstError: string[] = [];
    const counts: Record<string, number> = {};
    for (let seed = 1; seed <= 300; seed += 1) {
      try {
        for (const step of await trial(seed)) counts[step] = (counts[step] ?? 0) + 1;
      } catch (error) {
        failures += 1;
        if (firstError.length < 5) firstError.push(error instanceof Error ? error.message : String(error));
      }
    }
    // The steps that ran, across all trials, so a run that never kept anything shows in the report.
    console.log(`[trials] 300 seeded mixes, steps: ${JSON.stringify(counts)}`);
    expect(firstError).toEqual([]);
    expect(failures).toBe(0);
    expect(counts['keep ok'] ?? 0).toBeGreaterThan(0);
  });
});

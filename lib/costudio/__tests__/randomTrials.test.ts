import os from 'node:os';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { changeProject, createProject, readProject, redoChange, storeAsset, undoChange, type ChangeOutcome } from '../store';
import type { Project } from '../types';

/**
 * Random trials against the real store: seeded mixes of edits, library picks (as references), Undo, Redo, a lost answer (the same
 * request sent again) and a stale revision. After every step the film the screen holds must equal the saved film, and Undo and
 * Redo must restore exactly what the person had. A failure names its seed and step, so it can be replayed.
 */

const SEED_COUNT = 300;
const STEPS = 30;
const SCRATCH = path.join(os.tmpdir(), 'costudio-trials');
let root = '';
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...new Array(24).fill(0)]);

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'trials-'));
  process.env.CODOPTIC_STATE_DIR = root;
});

afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

/** A seeded generator (mulberry32): the same seed always makes the same series. */
function rng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (n: number) => Math.floor(next() * n),
    pick: <T,>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
    between: (lo: number, hi: number) => Math.round((lo + next() * (hi - lo)) * 10) / 10,
  };
}

/** The film as the person sees it and as it is saved: everything except the revision and the time it was changed. */
const contentOf = (p: Project) => {
  const { rev: _rev, updatedAt: _updated, ...rest } = p;
  return rest;
};

const LINES = ['The door opens at dawn.', 'Flour in the air.', '', 'Bread on the counter, warm from the oven.', 'Open from seven.'];
const NAMES = ['Dough', 'Main Street', 'Baker Ana', 'A long name that keeps going and going for the card', 'Shop front'];

type Outcome = ChangeOutcome;

/** One random change (one or two operations) for the film as it is now. Some are invalid on purpose: they must change nothing. */
function randomOps(r: ReturnType<typeof rng>, p: Project, hash: string, tag: string): unknown[] {
  const ids = p.shots.map((s) => s.id);
  const id = ids.length ? r.pick(ids) : 'no-shot';
  const count = () => Math.max(1, p.shots.length);
  const kinds: Array<() => unknown> = [
    () => ({ op: 'add_shot', shot: { name: r.pick(NAMES), line: r.pick(LINES), seconds: r.between(2, 8) } }),
    () => ({ op: 'set_shot', id, fields: { line: r.pick(LINES) } }),
    () => ({ op: 'set_shot', id, fields: { seconds: r.between(0.5, 12) } }),
    () => ({ op: 'move_shot', id, to: r.int(count() + 1) }),
    () => ({ op: 'remove_shot', id }),
    () => ({ op: 'duplicate_shot', id }),
    () => ({ op: 'split_shot', id, at: r.between(0.2, 9) }),
    () => ({ op: 'trim_shot', id, from: r.between(0, 2), to: r.between(0.5, 10) }),
    () => ({ op: 'set_poster', shot: r.int(3) === 0 ? null : id, at: r.between(0, 4) }),
    () => ({ op: 'set', fields: { music: { level: r.between(0, 1) } } }),
    () => ({ op: 'set_reference', reference: { id: `r${tag}${r.int(1000)}`, name: r.pick(NAMES), kind: r.pick(['person', 'place', 'style'] as const), look: 'warm light', asset: null } }),
    () => ({ op: 'add_take', shot: id, take: { id: `t${tag}${r.int(1000)}`, kind: 'still', asset: hash, mime: 'image/png', width: 1, height: 1, by: 'upload', prompt: '', costCents: 0, at: 1 }, use: true }),
  ];
  const list = [r.pick(kinds)()];
  if (r.int(4) === 0) list.push(r.pick(kinds)());
  return list;
}

/** The top-level fields (and shot ids) in which two films differ, for a failure message. */
function differing(a: object, b: object): string {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  const out: string[] = [];
  for (const k of keys) {
    const x = (a as Record<string, unknown>)[k];
    const y = (b as Record<string, unknown>)[k];
    if (JSON.stringify(x) === JSON.stringify(y)) continue;
    if (k === 'shots' && Array.isArray(x) && Array.isArray(y)) {
      out.push(`shots [${x.map((s: { id: string }) => s.id).join(',')}] vs [${y.map((s: { id: string }) => s.id).join(',')}]`);
      const ya = y as Array<{ id: string }>;
      for (const s of x as Array<Record<string, unknown>>) {
        const t = ya.find((q) => q.id === s.id);
        if (t && JSON.stringify(s) !== JSON.stringify(t)) out.push(`shot ${s.id} fields ${Object.keys(s).filter((f) => JSON.stringify(s[f]) !== JSON.stringify((t as Record<string, unknown>)[f])).join('/')}`);
      }
    } else out.push(k);
  }
  return out.join('; ') || 'nothing visible';
}

/** Fails the trial with the seed and step, so the failure can be replayed. */
function fail(seed: number, step: number, what: string): never {
  throw new Error(`trial seed ${seed}, step ${step}: ${what}`);
}

async function runTrial(seed: number): Promise<{ changes: number; undos: number; redos: number; lost: number; stale: number; refused: number }> {
  const r = rng(seed);
  const tally = { changes: 0, undos: 0, redos: 0, lost: 0, stale: 0, refused: 0 };
  const made = await createProject({ idea: `Trial film ${seed} of a bakery opening at dawn.`, title: `Trial ${seed}` });
  const stored = await storeAsset(made.id, 'picture', png);
  if (!stored.ok) fail(seed, 0, `the picture could not be stored: ${stored.reason}`);
  const hash = stored.hash;

  let screen: Project = made;
  const undo: Array<{ before: ReturnType<typeof contentOf>; ops: unknown[] }> = [];
  const redo: Array<{ before: ReturnType<typeof contentOf>; ops: unknown[] }> = [];
  let last: { requestId: string; ops: unknown[]; rev: number; project: Project } | null = null;
  let n = 0;

  /** The screen reads the film again after a refusal, as the app does; the film must then match what is saved. */
  const settle = async (step: number, out: Outcome) => {
    if (out.ok) screen = out.project;
    else if ('project' in out && out.project) screen = out.project;
    else screen = (await readProject(made.id)) ?? fail(seed, step, 'the film cannot be read');
    const saved = await readProject(made.id);
    if (!saved) fail(seed, step, 'the saved film is missing');
    if (JSON.stringify(saved) !== JSON.stringify(screen)) fail(seed, step, `the screen's film differs from the saved film (rev ${screen.rev} on screen, ${saved.rev} saved)`);
  };

  for (let step = 1; step <= STEPS; step++) {
    const roll = r.int(100);
    if (roll < 55) {
      // An ordinary edit, sent with the revision the screen holds.
      const before = screen;
      const ops = randomOps(r, before, hash, String(++n));
      const out = await changeProject(made.id, { rev: before.rev, requestId: `s${seed}-${step}`, by: 'person', ops });
      if (out.ok && !out.replayed) {
        if (out.project.rev !== before.rev + 1) fail(seed, step, `a change moved the revision from ${before.rev} to ${out.project.rev}`);
        undo.push({ before: contentOf(before), ops });
        redo.length = 0;
        tally.changes++;
        last = { requestId: `s${seed}-${step}`, ops, rev: before.rev, project: out.project };
      } else if (!out.ok) tally.refused++;
      await settle(step, out);
    } else if (roll < 65 && last) {
      // A lost answer: the same change is sent again with the same request id. It must be applied once, and nothing may change.
      const again = await changeProject(made.id, { rev: last.rev, requestId: last.requestId, by: 'person', ops: last.ops });
      if (!again.ok || !again.replayed) fail(seed, step, `a repeated request was not recognised (${JSON.stringify(again).slice(0, 160)})`);
      tally.lost++;
      await settle(step, again);
    } else if (roll < 72 && screen.rev > 0) {
      // A stale revision: the change is refused and the film stays as it is.
      const out = await changeProject(made.id, { rev: screen.rev - 1, requestId: `stale-${seed}-${step}`, by: 'person', ops: randomOps(r, screen, hash, `x${step}`) });
      if (out.ok) fail(seed, step, 'a change with an old revision was applied');
      tally.stale++;
      await settle(step, out);
    } else if (roll < 86) {
      // Undo: the film must be exactly what it was before the person's last change.
      const out = await undoChange(made.id, 'person');
      if (!out.ok) {
        if (undo.length > 0) fail(seed, step, `undo refused although a change can be undone: ${out.error}`);
        await settle(step, out);
        continue;
      }
      const entry = undo.pop();
      if (!entry) fail(seed, step, 'undo applied with nothing to undo');
      if (JSON.stringify(contentOf(out.project)) !== JSON.stringify(entry.before)) {
        fail(seed, step, `undo did not restore the film the person had; differs in ${differing(contentOf(out.project), entry.before)}; the change undone was ${JSON.stringify(entry.ops).slice(0, 300)}`);
      }
      redo.push({ before: contentOf(screen), ops: entry.ops });
      tally.undos++;
      await settle(step, out);
    } else {
      // Redo: the film must be exactly what it was before the undo.
      const out = await redoChange(made.id, 'person');
      if (!out.ok) {
        if (redo.length > 0) fail(seed, step, `redo refused although a change can be redone: ${out.error}`);
        await settle(step, out);
        continue;
      }
      const entry = redo.pop();
      if (!entry) fail(seed, step, 'redo applied with nothing to redo');
      // The redo must give back the film from before the undo, which the redo entry holds.
      if (JSON.stringify(contentOf(out.project)) !== JSON.stringify(entry.before)) {
        fail(seed, step, `redo did not restore the film the person had; differs in ${differing(contentOf(out.project), entry.before)}`);
      }
      undo.push({ before: contentOf(screen), ops: entry.ops });
      tally.redos++;
      await settle(step, out);
    }
  }
  return tally;
}

describe('random trials against the real store', () => {
  it(`${SEED_COUNT} seeded series of edits, picks, Undo, Redo, lost answers and stale revisions leave the screen equal to the saved film`, async () => {
    const totals = { changes: 0, undos: 0, redos: 0, lost: 0, stale: 0, refused: 0 };
    const failures: string[] = [];
    for (let seed = 1; seed <= SEED_COUNT; seed++) {
      try {
        const t = await runTrial(seed);
        for (const k of Object.keys(totals) as Array<keyof typeof totals>) totals[k] += t[k];
      } catch (error) {
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }
    console.log(`random trials: ${SEED_COUNT} seeds x ${STEPS} steps; ${JSON.stringify(totals)}; failures: ${failures.length}`);
    for (const f of failures.slice(0, 20)) console.log(f);
    expect(failures).toEqual([]);
  }, 900_000);
});

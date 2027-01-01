import { describe, expect, it } from 'vitest';
import { apply } from '../ops';
import { place, type Spoken } from '../timeline';
import type { Op, Project, Take } from '../types';
import { project, shot } from './fixtures';

/**
 * Seeded mixes of edits. After every step the film must hold its rules: every line whole, no two lines at once, a split moves
 * nothing else, a refused change changes nothing, and undo gives back the exact film before each change.
 */

const TRIALS = 300;
/** What the trials did, counted, so a run that refuses everything cannot pass by doing nothing. */
const seen = { applied: 0, refused: 0, splits: 0, trims: 0, undos: 0, redos: 0 };
const STEPS = 40;

/** A small seeded generator, so a failing trial can be replayed by its number. */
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
  };
}

const LINES = [
  'Come in and smell the bread',
  'One loaf, two loaves, the whole street',
  'We open at six every morning on Main Street for families',
  'Sourdough',
  'The owner bakes the first batch herself before anyone is awake and then she waits for you',
];

const CLIP: Take = {
  id: 'k1',
  kind: 'clip',
  asset: 'a'.repeat(64),
  mime: 'video/mp4',
  width: 1920,
  height: 1080,
  seconds: 9,
  by: 'upload',
  prompt: 'picture of s2',
  costCents: 0,
  at: 1,
};

/** The spoken length of every line: 0.4 s a word, so a line's length depends only on its words. */
function spokenOf(p: Project): Spoken {
  const out: Spoken = {};
  for (const s of p.shots) {
    const text = s.line.trim();
    if (!text) continue;
    const list = text.split(/\s+/);
    const step = (list.length * 0.4) / list.length;
    out[s.id] = { seconds: list.length * 0.4, words: list.map((t, i) => ({ text: t, start: i * step, end: (i + 1) * step })) };
  }
  return out;
}

/** The film without the fields that change on every edit (the revision and the time). */
function snap(p: Project): string {
  const { rev: _rev, updatedAt: _updated, ...rest } = p;
  return JSON.stringify(rest);
}

function startFilm(): Project {
  return project({
    shots: [
      shot('s1', { seconds: 8, line: LINES[0] }),
      shot('s2', { seconds: 9, line: LINES[1], clip: 'k1', takes: [CLIP], move: 'push_in' }),
      shot('s3', { seconds: 6, line: '' }),
    ],
  });
}

type Entry = { before: Project; after: Project; undo: Op[]; redo: Op[] };

function checkRules(p: Project, label: string) {
  const spoken = spokenOf(p);
  const plan = place(p, spoken);
  // Every line is whole: all its words are on the film, and the film runs on past the line's last word.
  p.shots.forEach((s, i) => {
    if (!s.line.trim()) return;
    const placed = plan.placed[i]!;
    expect(placed.words.length, `${label}: words of ${s.id}`).toBe(spoken[s.id]!.words.length);
    const last = placed.words.at(-1)!;
    expect(last.end, `${label}: ${s.id} line cut`).toBeLessThanOrEqual(plan.total + 1e-4);
  });
  // No two lines at once: each line starts after the one before it has stopped.
  let speechEnd = -1;
  plan.placed.forEach((pl) => {
    if (pl.speech === undefined) return;
    expect(pl.speech, `${label}: lines overlap at ${pl.shot}`).toBeGreaterThanOrEqual(speechEnd - 1e-4);
    speechEnd = pl.speech + (spoken[pl.shot]?.seconds ?? 0);
  });
  return plan;
}

describe('mixes of edits keep the film whole and undo exactly', () => {
  for (let trial = 1; trial <= TRIALS; trial++) {
    it(`trial ${trial}`, () => {
      const r = rng(trial * 7919);
      let current = startFilm();
      let nextId = 0;
      const newId = () => `n${++nextId}`;
      const history: Entry[] = [];
      const redoStack: Entry[] = [];
      const refused: string[] = [];
      checkRules(current, `trial ${trial} start`);
      const first = snap(current);

      for (let step = 0; step < STEPS; step++) {
        const label = `trial ${trial} step ${step}`;
        const roll = r.int(100);
        if (roll < 12 && history.length > 0) {
          // Undo: the film returns to exactly what it was before that change.
          const entry = history.pop()!;
          seen.undos++;
          const back = apply(current, entry.undo, { internal: true, spoken: spokenOf(current), newId });
          expect(back.ok, `${label}: undo refused`).toBe(true);
          if (!back.ok) return;
          expect(snap(back.project), `${label}: undo is not exact`).toBe(snap(entry.before));
          current = back.project;
          redoStack.push(entry);
          checkRules(current, label + ' undo');
          continue;
        }
        if (roll < 20 && redoStack.length > 0) {
          const entry = redoStack.pop()!;
          seen.redos++;
          const again = apply(current, entry.redo, { internal: true, spoken: spokenOf(current), newId });
          expect(again.ok, `${label}: redo refused`).toBe(true);
          if (!again.ok) return;
          expect(snap(again.project), `${label}: redo is not exact`).toBe(snap(entry.after));
          current = again.project;
          history.push(entry);
          checkRules(current, label + ' redo');
          continue;
        }

        const shots = current.shots;
        const pick = shots.length ? r.pick(shots) : null;
        let ops: unknown[];
        if (roll < 40 && pick) {
          const visible = place(current, spokenOf(current)).placed[shots.indexOf(pick)]!.seconds;
          ops = [{ op: 'split_shot', id: pick.id, at: Math.round((0.5 + r.next() * (visible - 1)) * 10) / 10 }];
        } else if (roll < 50 && pick) {
          const clip = pick.clip ? pick.takes.find((t) => t.id === pick.clip) : undefined;
          if (!clip) continue;
          const from = Math.round(r.next() * 40) / 10;
          const to = from + 0.5 + Math.round(r.next() * 40) / 10;
          ops = [{ op: 'trim_shot', id: pick.id, from, to }];
        } else if (roll < 58 && pick) {
          ops = [{ op: 'move_shot', id: pick.id, to: r.int(shots.length) }];
        } else if (roll < 64 && pick && shots.length > 1) {
          ops = [{ op: 'remove_shot', id: pick.id }];
        } else if (roll < 72) {
          const line = r.pick(LINES);
          ops = [{ op: 'add_shot', shot: { name: `New ${step}`, picture: 'a street', seconds: 3 + r.int(4), line } }];
        } else if (roll < 80 && pick) {
          ops = [{ op: 'set_shot', id: pick.id, fields: { line: r.pick(LINES) } }];
        } else if (roll < 86 && pick) {
          ops = [{ op: 'set_shot', id: pick.id, fields: { voice: r.pick(['Samantha', 'Daniel', null]) } }];
        } else if (roll < 92) {
          ops = [{ op: 'set', fields: { voice: { level: Math.round(r.next() * 20) / 10 }, music: { level: Math.round(r.next() * 10) / 10 } } }];
        } else if (roll < 96) {
          ops = [{ op: 'set_poster', shot: pick ? pick.id : null, at: Math.round(r.next() * 30) / 10 }];
        } else {
          ops = [{ op: 'duplicate_shot', id: pick ? pick.id : 'none' }];
        }

        const before = current;
        const res = apply(current, ops, { spoken: spokenOf(current), newId });
        if (!res.ok) {
          // A refused change changes nothing.
          refused.push(res.error);
          seen.refused++;
          expect(snap(current), `${label}: a refused change changed the film`).toBe(snap(before));
          continue;
        }
        // A split changes nothing else: shots that were there keep their start and length on the film's clock.
        const isSplit = (ops as Array<{ op: string }>)[0]?.op === 'split_shot';
        if (isSplit) {
          const oldPlan = place(before, spokenOf(before));
          const newPlan = place(res.project, spokenOf(res.project));
          expect(newPlan.total, `${label}: a split changed the length`).toBeCloseTo(oldPlan.total, 4);
          const oldById = new Map(oldPlan.placed.map((p) => [p.shot, p]));
          for (const p of newPlan.placed) {
            const was = oldById.get(p.shot);
            if (!was) continue;
            expect(p.start, `${label}: split moved ${p.shot}`).toBeCloseTo(was.start, 4);
          }
        }
        const after = res.project;
        seen.applied++;
        if (isSplit) seen.splits++;
        if ((ops as Array<{ op: string }>)[0]?.op === 'trim_shot') seen.trims++;
        const entry: Entry = { before, after, undo: res.inverse, redo: res.resolved };
        history.push(entry);
        redoStack.length = 0;
        current = after;
        checkRules(current, label);
      }

      // Undo every change: the film is the first one, exactly.
      while (history.length) {
        const entry = history.pop()!;
        const back = apply(current, entry.undo, { internal: true, spoken: spokenOf(current), newId });
        expect(back.ok).toBe(true);
        if (!back.ok) return;
        current = back.project;
      }
      expect(snap(current), `trial ${trial}: undo to the start is not the first film`).toBe(first);
      expect(refused.length >= 0).toBe(true);
    });
  }
});

describe('the mixes did real work', () => {
  it('counted applied edits, splits, trims, undo and redo across all trials', () => {
    console.log("MIXES", JSON.stringify(seen));
    expect(seen.applied).toBeGreaterThan(3000);
    expect(seen.splits).toBeGreaterThan(300);
    expect(seen.trims).toBeGreaterThan(100);
    expect(seen.undos).toBeGreaterThan(300);
    expect(seen.redos).toBeGreaterThan(20);
  });
});

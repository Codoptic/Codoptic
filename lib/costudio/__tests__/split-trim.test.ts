import { describe, expect, it } from 'vitest';
import { apply, parseOps } from '../ops';
import { place, type Spoken } from '../timeline';
import type { Op, Project, Take } from '../types';
import { project, shot } from './fixtures';

const clipTake = (seconds: number): Take => ({
  id: 'k1',
  kind: 'clip',
  asset: 'a'.repeat(64),
  mime: 'video/mp4',
  width: 1920,
  height: 1080,
  seconds,
  by: 'upload',
  prompt: 'picture of s1',
  costCents: 0,
  at: 1,
});

/** A counter for new ids, so a test reads the same every time. */
function ids() {
  let n = 0;
  return () => `n${++n}`;
}

const words = (text: string, seconds: number) => {
  const list = text.split(' ');
  const step = seconds / list.length;
  return list.map((t, i) => ({ text: t, start: i * step, end: (i + 1) * step }));
};

function run(p: Project, list: unknown, extra: { spoken?: Spoken; internal?: boolean } = {}) {
  const r = apply(p, list, { newId: ids(), ...extra });
  if (!r.ok) throw new Error(r.error);
  return r;
}

describe('split a shot', () => {
  it('a 10 s shot with an 8 s line, split at 4 s: 4 s and 6 s, the film is still 10 s, and the line stays whole', () => {
    const line = 'one two three four five six seven eight nine';
    const p = project({ shots: [shot('s1', { seconds: 10, line })] });
    const spoken: Spoken = { s1: { seconds: 8, words: words(line, 8) } };
    const split = run(p, [{ op: 'split_shot', id: 's1', at: 4 }], { spoken });
    expect(split.project.shots.map((s) => [s.id, s.seconds, s.line])).toEqual([
      ['s1', 4, line],
      ['n1', 6, ''],
    ]);
    const plan = place(split.project, spoken);
    expect(plan.total).toBe(10);
    expect(plan.placed.map((p) => [p.shot, p.start, p.seconds])).toEqual([
      ['s1', 0, 4],
      ['n1', 4, 6],
    ]);
    // The line is heard from 0 to 8 s, across the cut: the second half is silent, the words are on the film's clock.
    expect(plan.placed[0]!.speech).toBe(0);
    expect(plan.placed[0]!.words.at(-1)!.end).toBeCloseTo(8, 5);
    expect(plan.placed[1]!.speech).toBeUndefined();
  });

  it('one undo gives back the one shot exactly, with its line, takes and title', () => {
    const take: Take = { id: 't1', kind: 'still', asset: 'b'.repeat(64), mime: 'image/png', width: 10, height: 10, by: 'upload', prompt: 'picture of s1', costCents: 0, at: 1 };
    const s = shot('s1', { seconds: 10, line: 'Hello there.', title: { text: 'Title', place: 'lower' }, takes: [take], still: 't1' });
    const p = project({ shots: [s] });
    const split = run(p, [{ op: 'split_shot', id: 's1', at: 4 }]);
    const back = apply(split.project, split.inverse, { internal: true });
    if (!back.ok) throw new Error(back.error);
    expect(JSON.stringify(back.project.shots)).toBe(JSON.stringify(p.shots));
  });

  it('refuses a split that leaves less than a second on one side', () => {
    const p = project({ shots: [shot('s1', { seconds: 10 })] });
    const r = apply(p, [{ op: 'split_shot', id: 's1', at: 9.5 }]);
    expect(r.ok).toBe(false);
  });

  it('a clip made in parts, split: the second half starts inside the same clip, so no new clip is made', () => {
    const p = project({ shots: [shot('s1', { seconds: 8, clip: 'k1', takes: [clipTake(8)] })] });
    const split = run(p, [{ op: 'split_shot', id: 's1', at: 3 }]);
    const [a, b] = split.project.shots;
    expect(a!.clip).toBe('k1');
    expect(b!.takes.find((t) => t.id === b!.clip)!.trimFrom).toBe(3);
    expect(b!.clip).not.toBe('k1');
    expect(b!.takes[0]!.asset).toBe(clipTake(8).asset);
  });

  it('a line that starts while an earlier line still runs waits for it, and its shot grows', () => {
    // A split first half (4 s) carries its 8 s line; the next shot has a line of its own and starts at 4 s.
    const spoken: Spoken = { s1: { seconds: 8, words: words('a long line', 8) }, s2: { seconds: 2, words: words('next', 2) } };
    const p = project({
      shots: [shot('s1', { seconds: 4, line: 'a long line', carry: 's2' }), shot('s2', { seconds: 3, line: 'next' })],
    });
    const plan = place(p, spoken);
    const s2 = plan.placed.find((x) => x.shot === 's2')!;
    expect(s2.start).toBe(4);
    expect(s2.speech).toBe(8);
    expect(s2.seconds).toBeCloseTo(6.4, 5);
    expect(plan.total).toBeCloseTo(10.4, 5);
  });
});

describe('trim a shot', () => {
  it('trims a 4.9 s clip to 1 to 3 s: the shot is 2 s and starts 1 s into the clip', () => {
    const p = project({ shots: [shot('s1', { seconds: 4.9, clip: 'k1', takes: [clipTake(4.9)] })] });
    const r = run(p, [{ op: 'trim_shot', id: 's1', from: 1, to: 3 }]);
    expect(r.project.shots[0]).toMatchObject({ seconds: 2, takes: [{ id: 'k1', trimFrom: 1 }] });
  });

  it('refuses a trim that ends after the clip', () => {
    const p = project({ shots: [shot('s1', { seconds: 4.9, clip: 'k1', takes: [clipTake(4.9)] })] });
    const r = apply(p, [{ op: 'trim_shot', id: 's1', from: 1, to: 6 }]);
    expect(r).toMatchObject({ ok: false });
  });

  it('a 3 s line is not trimmed below what it needs: it says how long the voice needs', () => {
    const spoken: Spoken = { s1: { seconds: 3, words: words('a b c', 3) } };
    const p = project({ shots: [shot('s1', { seconds: 4, line: 'a b c' })] });
    const r = apply(p, [{ op: 'trim_shot', id: 's1', to: 2 }], { spoken });
    expect(r).toEqual({ ok: false, error: 'The voice needs 3.4 s for this line. Make the shot at least 3.4 s, or change the line.' });
  });

  it('a still trims its end only', () => {
    const p = project({ shots: [shot('s1', { seconds: 6 })] });
    expect(apply(p, [{ op: 'trim_shot', id: 's1', from: 1, to: 3 }])).toMatchObject({ ok: false });
    expect(run(p, [{ op: 'trim_shot', id: 's1', from: 0, to: 3 }]).project.shots[0]!.seconds).toBe(3);
  });

  it('undo of a trim restores the shot exactly', () => {
    const p = project({ shots: [shot('s1', { seconds: 4.9, clip: 'k1', takes: [clipTake(4.9)] })] });
    const r = run(p, [{ op: 'trim_shot', id: 's1', from: 1, to: 3 }]);
    const back = apply(r.project, r.inverse, { internal: true });
    if (!back.ok) throw new Error(back.error);
    expect(JSON.stringify(back.project.shots)).toBe(JSON.stringify(p.shots));
  });
});

describe('start picture', () => {
  it('sets the start picture to a frame of a shot and clears it, and undo leaves no trace of it', () => {
    const take: Take = { id: 't1', kind: 'still', asset: 'c'.repeat(64), mime: 'image/png', width: 10, height: 10, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
    const p = project({ shots: [shot('s1'), shot('s2', { seconds: 5, takes: [take], still: 't1' })] });
    expect('poster' in p).toBe(false);
    const set = run(p, [{ op: 'set_poster', shot: 's2', at: 2 }]);
    expect(set.project.poster).toEqual({ shot: 's2', at: 2 });
    const back = apply(set.project, set.inverse, { internal: true });
    if (!back.ok) throw new Error(back.error);
    expect(JSON.stringify(back.project)).toBe(JSON.stringify({ ...p, rev: back.project.rev, updatedAt: back.project.updatedAt }));
  });

  it('refuses a start picture past the shot, or on a shot with no picture', () => {
    const p = project({ shots: [shot('s1', { seconds: 4 })] });
    expect(apply(p, [{ op: 'set_poster', shot: 's1', at: 1 }])).toMatchObject({ ok: false });
  });

  it('removing the shot that holds the start picture clears it, and undo gives it back', () => {
    const take: Take = { id: 't1', kind: 'still', asset: 'c'.repeat(64), mime: 'image/png', width: 10, height: 10, by: 'upload', prompt: 'x', costCents: 0, at: 1 };
    const s = shot('s2', { seconds: 5, takes: [take], still: 't1' });
    const p = project({ shots: [shot('s1'), s], poster: { shot: 's2', at: 1 } });
    const removed = run(p, [{ op: 'remove_shot', id: 's2' }]);
    expect(removed.project.poster).toBeNull();
    const back = apply(removed.project, removed.inverse, { internal: true });
    if (!back.ok) throw new Error(back.error);
    expect(back.project.poster).toEqual({ shot: 's2', at: 1 });
    expect(back.project.shots.map((x) => x.id)).toEqual(['s1', 's2']);
  });
});

describe('levels and voices', () => {
  it('a shot has its own voice; undo removes it', () => {
    const p = project({ shots: [shot('s1', { line: 'Hi.' })] });
    const set = run(p, [{ op: 'set_shot', id: 's1', fields: { voice: 'Alex' } }]);
    expect(set.project.shots[0]!.voice).toBe('Alex');
    const back = apply(set.project, set.inverse, { internal: true });
    if (!back.ok) throw new Error(back.error);
    expect(JSON.stringify(back.project.shots)).toBe(JSON.stringify(p.shots));
  });

  it('refuses a voice name that is not a voice name', () => {
    const p = project({ shots: [shot('s1', { line: 'Hi.' })] });
    expect(apply(p, [{ op: 'set_shot', id: 's1', fields: { voice: '../../etc' } }])).toMatchObject({ ok: false });
  });

  it('levels are kept in range, and undo restores a voice object exactly, with no level key when there was none', () => {
    const p = project();
    expect(apply(p, [{ op: 'set', fields: { voice: { ...p.voice, level: 3 } } }])).toMatchObject({ ok: false });
    const set = run(p, [{ op: 'set', fields: { voice: { ...p.voice, level: 0.5 }, music: { ...p.music, under: 1.5 } } }]);
    expect(set.project.voice.level).toBe(0.5);
    expect(set.project.music.under).toBe(1.5);
    const back = apply(set.project, set.inverse, { internal: true });
    if (!back.ok) throw new Error(back.error);
    expect(JSON.stringify(back.project.voice)).toBe(JSON.stringify(p.voice));
    expect(JSON.stringify(back.project.music)).toBe(JSON.stringify(p.music));
  });
});

describe('parsing', () => {
  it('reads the new changes and their plain names', () => {
    expect(parseOps([{ op: 'split', id: 's1', at: 4 }])).toEqual({ ok: true, ops: [{ op: 'split_shot', id: 's1', at: 4 }] });
    expect(parseOps([{ op: 'trim', id: 's1', from: 1, to: 3 }])).toEqual({ ok: true, ops: [{ op: 'trim_shot', id: 's1', from: 1, to: 3 }] });
    expect(parseOps([{ op: 'poster', shot: 's2', at: 2 }])).toEqual({ ok: true, ops: [{ op: 'set_poster', shot: 's2', at: 2 }] });
  });

  it('does not let a model send the undo-only changes', () => {
    expect(parseOps([{ op: 'put_shot', shot: {} }]).ok).toBe(false);
    expect(parseOps([{ op: 'put_poster', poster: null }]).ok).toBe(false);
    expect(parseOps([{ op: 'set', fields: { voice: {} }, exact: true }])).toEqual({ ok: true, ops: [{ op: 'set', fields: { voice: {} } }] });
  });
});

describe('a film from before this change', () => {
  it('places, and keeps its length, the same as before: no voice level, no trim, no carry', () => {
    const line = 'Welcome to the bakery on Main Street.';
    const legacy = project({ shots: [shot('s1', { seconds: 4, line }), shot('s2', { seconds: 3, cut: 'fade_black' })] }) as Project;
    const spoken: Spoken = { s1: { seconds: 5.2, words: words(line, 5.2) } };
    const plan = place(legacy, spoken);
    // The line is longer than the shot, so the shot is as long as the line plus a breath: the rule that has always held.
    expect(plan.placed[0]!.seconds).toBeCloseTo(5.6, 5);
    expect(plan.placed[0]!.speech).toBe(0);
    expect(legacy.voice.level).toBeUndefined();
    expect(legacy.shots[0]!.voice).toBeUndefined();
  });

  it('opens and applies an edit without the new fields', () => {
    const legacy = project({ shots: [shot('s1', { seconds: 4 })] });
    const r = apply(legacy, [{ op: 'set_shot', id: 's1', fields: { move: 'push_in' } }]);
    expect(r.ok).toBe(true);
  });
});

/**
 * Random mixes: a few hundred seeded runs of edits, undos and redos in any order. The film after any mix must be the same as
 * the plain list of the edits that are still in force, applied in order. Run with fixed seeds so a failure can be replayed.
 */
function rng(seed: number) {
  let x = seed >>> 0 || 1;
  return () => {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    return x / 0x100000000;
  };
}

function randomEdit(r: () => number, p: Project, counter: { n: number }): Op[] {
  const pick = <T,>(list: T[]): T => list[Math.floor(r() * list.length)]!;
  const ids = p.shots.map((s) => s.id);
  const id = ids.length ? pick(ids) : 'none';
  const shotNow = p.shots.find((s) => s.id === id);
  const roll = r();
  if (roll < 0.2 || ids.length === 0) {
    counter.n += 1;
    return [{ op: 'add_shot', shot: { id: `x${counter.n}`, picture: `picture ${counter.n}`, line: r() < 0.5 ? `line ${counter.n}` : '', seconds: 4 + Math.floor(r() * 4) } }];
  }
  if (roll < 0.35 && shotNow && shotNow.seconds >= 2) {
    return [{ op: 'split_shot', id, at: 1 + Math.floor(r() * (shotNow.seconds - 2)) }];
  }
  if (roll < 0.45 && shotNow) {
    const to = 1 + Math.floor(r() * (shotNow.seconds - 1));
    return [{ op: 'trim_shot', id, from: 0, to }];
  }
  if (roll < 0.55) return [{ op: 'set_shot', id, fields: { voice: r() < 0.5 ? null : 'Alex' } }];
  if (roll < 0.62) return [{ op: 'set', fields: { voice: { level: Math.round(r() * 20) / 10 } } }];
  if (roll < 0.68) return [{ op: 'set', fields: { music: { under: Math.round(r() * 20) / 10 } } }];
  if (roll < 0.76 && shotNow) return [{ op: 'set_poster', shot: id, at: 0 }];
  if (roll < 0.8) return [{ op: 'set_poster', shot: null, at: 0 }];
  if (roll < 0.86) return [{ op: 'move_shot', id, to: 1 + Math.floor(r() * ids.length) }];
  if (roll < 0.92) return [{ op: 'duplicate_shot', id }];
  return [{ op: 'remove_shot', id }];
}

function withoutStamps(p: Project) {
  // No start picture and a cleared one are the same film; the revision and time of the last change are not part of the film.
  const { rev: _rev, updatedAt: _u, poster, ...rest } = p;
  return JSON.stringify(poster ? { ...rest, poster } : rest);
}

describe('undo and redo in random order', () => {
  it('300 seeded mixes end in the same film as the plain list of edits still in force', () => {
    let failures = 0;
    let firstFailure = '';
    let edits = 0;
    let undos = 0;
    let redos = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const r = rng(seed);
      const counter = { n: 0 };
      const make = ids();
      const start = project({ shots: [shot('s1', { seconds: 8, line: 'First line here.' }), shot('s2', { seconds: 5 })] });
      let current = start;
      const undo: { forward: Op[]; inverse: Op[] }[] = [];
      const redo: { forward: Op[]; inverse: Op[] }[] = [];
      for (let step = 0; step < 30; step += 1) {
        const roll = r();
        if (roll < 0.6) {
          const list = randomEdit(r, current, counter);
          const res = apply(current, list, { newId: make });
          if (!res.ok) continue;
          current = res.project;
          undo.push({ forward: res.resolved, inverse: res.inverse });
          redo.length = 0;
          edits += 1;
        } else if (roll < 0.8 && undo.length > 0) {
          const e = undo.pop()!;
          const res = apply(current, e.inverse, { internal: true });
          if (!res.ok) throw new Error(`seed ${seed}: undo refused: ${res.error}`);
          current = res.project;
          redo.push(e);
          undos += 1;
        } else if (redo.length > 0) {
          const e = redo.pop()!;
          const res = apply(current, e.forward, { internal: true });
          if (!res.ok) throw new Error(`seed ${seed}: redo refused: ${res.error}`);
          current = res.project;
          undo.push({ forward: e.forward, inverse: res.inverse });
          redos += 1;
        }
      }
      // The plain list: every edit still in force, in order, from the start. New ids are made by a fresh counter, so compare
      // shapes that do not depend on which id was made, by replaying the same forward lists with the same counter.
      let plain = start;
      const remake = ids();
      for (const e of undo) {
        const res = apply(plain, e.forward, { internal: true, newId: remake });
        if (!res.ok) throw new Error(`seed ${seed}: plain list refused: ${res.error}`);
        plain = res.project;
      }
      if (withoutStamps(plain) !== withoutStamps(current)) {
        failures += 1;
        if (!firstFailure) firstFailure = `seed ${seed}: plain and current differ`;
      }
      // Undo all the way back: the film is the one it started as.
      let back = current;
      while (undo.length > 0) {
        const e = undo.pop()!;
        const step = apply(back, e.inverse, { internal: true });
        if (!step.ok) throw new Error(`seed ${seed}: undo to start refused: ${step.error}`);
        back = step.project;
      }
      if (withoutStamps(back) !== withoutStamps(start)) {
        failures += 1;
        if (!firstFailure) firstFailure = `seed ${seed}: undo to start differs`;
      }
    }
    expect({ firstFailure, failures, edits: edits > 1000, undos: undos > 100, redos: redos > 10 }).toEqual({ firstFailure: '', failures: 0, edits: true, undos: true, redos: true });
  });
});

describe('what the person sees (placed length, carry, speech kept)', () => {
  const line = 'one two three four five six seven eight nine';
  const spoken: Spoken = { s1: { seconds: 8, words: words(line, 8) } };

  it('a 5 s shot with an 8 s line is seen as 8.4 s: splitting it at 3 s or 6 s changes neither the film length nor the next shot', () => {
    const p = project({ shots: [shot('s1', { seconds: 5, line }), shot('s2', { seconds: 3, line: 'next' })] });
    const before = place(p, { ...spoken, s2: { seconds: 1, words: words('next', 1) } });
    for (const at of [3, 6]) {
      const split = run(p, [{ op: 'split_shot', id: 's1', at }], { spoken: { ...spoken, s2: { seconds: 1, words: words('next', 1) } } });
      const after = place(split.project, { ...spoken, s2: { seconds: 1, words: words('next', 1) } });
      expect(after.total).toBe(before.total);
      const nextNow = after.placed.find((x) => x.shot === 's2')!;
      const nextBefore = before.placed.find((x) => x.shot === 's2')!;
      expect(nextNow.start).toBe(nextBefore.start);
      expect(nextNow.speech).toBe(nextBefore.speech);
    }
  });

  it('a split that would be refused: the person is told which shot is at stake, and nothing changes', () => {
    const p = project({ shots: [shot('s1', { seconds: 5, line }), shot('s2', { seconds: 3 })] });
    expect(apply(p, [{ op: 'split_shot', id: 's1', at: 8 }], { spoken })).toMatchObject({ ok: false });
  });

  it('the last shot split at 4 s, then its second half deleted: the line is not cut, the film is made as long as the line', () => {
    const p = project({ shots: [shot('s1', { seconds: 10, line })] });
    const split = run(p, [{ op: 'split_shot', id: 's1', at: 4 }], { spoken });
    const removed = run(split.project, [{ op: 'remove_shot', id: split.project.shots[1]!.id }], { spoken });
    const plan = place(removed.project, spoken);
    expect(plan.total).toBeGreaterThanOrEqual(8);
    expect(plan.placed[0]!.seconds).toBeGreaterThanOrEqual(8);
  });

  it('a carried line ends when its line changes: the next shot then gets the ordinary rule', () => {
    const p = project({ shots: [shot('s1', { seconds: 10, line }), shot('s2', { seconds: 3, line: '' , picture: 'next' })] });
    const split = run(p, [{ op: 'split_shot', id: 's1', at: 4 }], { spoken });
    const changed = run(split.project, [{ op: 'set_shot', id: 's1', fields: { line: 'short' } }], { spoken });
    expect(changed.project.shots[0]!.carry).toBeUndefined();
  });

  it('a carry holds only while its own second half follows: moving the second half away ends it', () => {
    const p = project({ shots: [shot('s1', { seconds: 10, line }), shot('s2', { seconds: 3, picture: 'other' })] });
    const split = run(p, [{ op: 'split_shot', id: 's1', at: 4 }], { spoken });
    const moved = run(split.project, [{ op: 'move_shot', id: split.project.shots[1]!.id, to: 3 }], { spoken });
    // The first half is no longer followed by its second half, so it is made as long as its line needs again.
    const plan = place(moved.project, spoken);
    expect(plan.placed[0]!.seconds).toBeGreaterThan(4);
  });
});

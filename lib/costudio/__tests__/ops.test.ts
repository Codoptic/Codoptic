import { describe, expect, it } from 'vitest';
import { apply, isStale, parseOps } from '../ops';
import type { Project, Shot, Take } from '../types';

const ids = (start = 1) => {
  let n = start;
  return () => `id${n++}`;
};

function shot(id: string, extra: Partial<Shot> = {}): Shot {
  return {
    id,
    name: id,
    scene: 'main',
    picture: `picture of ${id}`,
    action: '',
    references: [],
    line: '',
    title: null,
    seconds: 4,
    move: 'hold',
    cut: 'cut',
    takes: [],
    still: null,
    clip: null,
    ...extra,
  };
}

export function project(extra: Partial<Project> = {}): Project {
  return {
    id: 'p1',
    title: 'Bakery',
    idea: 'A bakery opens on Main Street.',
    purpose: 'Get people in the door',
    audience: 'Local families',
    formats: ['16:9'],
    look: 'warm film grain',
    brand: { ink: '#111111', paper: '#ffffff', accent: '#c2410c', font: 'Inter' },
    references: [{ id: 'owner', name: 'The owner', kind: 'person', look: 'woman, 50s, apron', asset: null }],
    shots: [shot('s1'), shot('s2', { seconds: 6 }), shot('s3')],
    voice: { on: true, engine: 'mac', name: 'Samantha', rate: 170 },
    music: { asset: null, title: '', level: 0.3 },
    captions: { on: true, style: 'plain' },
    budgetCents: 0,
    rev: 0,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  };
}

const take = (id: string, extra: Partial<Take> = {}): Take => ({
  id,
  kind: 'still',
  asset: 'a'.repeat(64),
  mime: 'image/png',
  width: 1920,
  height: 1080,
  by: 'upload',
  prompt: 'picture of s1',
  costCents: 0,
  at: 1,
  ...extra,
});

describe('apply: shots', () => {
  it('adds a shot at a 1-based position and returns an inverse that removes it', () => {
    const p = project();
    const r = apply(p, [{ op: 'add_shot', at: 2, shot: { name: 'Door', picture: 'the bakery door at dawn', seconds: 5 } }], { newId: ids() });
    if (!r.ok) throw new Error(r.error);
    expect(r.project.shots.map((s) => s.id)).toEqual(['s1', 'id1', 's2', 's3']);
    expect(r.project.shots[1]!.seconds).toBe(5);
    const back = apply(r.project, r.inverse);
    if (!back.ok) throw new Error(back.error);
    expect(back.project.shots.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
  });

  it('refuses a shot with neither a picture nor a line, with one plain sentence', () => {
    const r = apply(project(), [{ op: 'add_shot', shot: { name: 'Empty' } }]);
    expect(r).toEqual({ ok: false, error: 'Give the new shot a picture or a line to say.' });
  });

  it('accepts a shot number in place of an id, and says where the shots are when it is missing', () => {
    const r = apply(project(), [{ op: 'set_shot', id: '2', fields: { move: 'push_in' } }]);
    if (!r.ok) throw new Error(r.error);
    expect(r.project.shots[1]!.move).toBe('push_in');
    const missing = apply(project(), [{ op: 'set_shot', id: 'nope', fields: { move: 'push_in' } }]);
    expect(missing).toEqual({ ok: false, error: 'There is no shot "nope". The shots are 1 to 3: s1, s2, s3.' });
  });

  it('forgives loose input: "12s" seconds, "Push In" moves, a single reference as text, and inline fields', () => {
    const r = apply(project(), [{ op: 'set_shot', id: 's1', seconds: '12s', move: 'Push In', references: 'owner' }]);
    if (!r.ok) throw new Error(r.error);
    expect(r.project.shots[0]).toMatchObject({ seconds: 12, move: 'push_in', references: ['owner'] });
  });

  it('refuses a length outside 1 to 20 seconds, and a film longer than 10 minutes', () => {
    expect(apply(project(), [{ op: 'set_shot', id: 's1', fields: { seconds: 21 } }])).toEqual({
      ok: false,
      error: 'A shot is 1 to 20 seconds. Set "s1" to a length in that range.',
    });
    const long = project({ shots: Array.from({ length: 40 }, (_, i) => shot(`x${i}`, { seconds: 20 })) });
    const r = apply(long, [{ op: 'add_shot', shot: { picture: 'one more', seconds: 20 } }], { newId: ids() });
    expect(r).toEqual({ ok: false, error: 'The film would run 13 minutes 40 seconds. The most is 10 minutes: shorten a shot or remove one.' });
  });

  it('refuses a reference that is not in the project, and says how to add it', () => {
    const r = apply(project(), [{ op: 'set_shot', id: 's1', fields: { references: ['chef'] } }]);
    expect(r).toEqual({ ok: false, error: 'There is no reference "chef". Add it first with set_reference, or remove it from the shot.' });
  });

  it('moves, removes and duplicates shots, each with an inverse', () => {
    const p = project();
    const moved = apply(p, [{ op: 'move_shot', id: 's3', to: 1 }]);
    if (!moved.ok) throw new Error(moved.error);
    expect(moved.project.shots.map((s) => s.id)).toEqual(['s3', 's1', 's2']);
    expect(apply(moved.project, moved.inverse).ok && (apply(moved.project, moved.inverse) as { project: Project }).project.shots.map((s) => s.id)).toEqual(['s1', 's2', 's3']);

    const dup = apply(p, [{ op: 'duplicate_shot', id: 's2' }], { newId: ids(10) });
    if (!dup.ok) throw new Error(dup.error);
    expect(dup.project.shots.map((s) => s.id)).toEqual(['s1', 's2', 'id10', 's3']);
    expect(dup.project.shots[2]!.name).toBe('s2 (copy)');

    const removed = apply(p, [{ op: 'remove_shot', id: 's2' }]);
    if (!removed.ok) throw new Error(removed.error);
    const restored = apply(removed.project, removed.inverse);
    if (!restored.ok) throw new Error(restored.error);
    expect(restored.project.shots).toEqual(p.shots);
  });

  it('a whole list is one undo step: its inverse puts back every field of every change', () => {
    const p = project();
    const r = apply(p, [
      { op: 'set_shot', id: 's1', fields: { picture: 'a new picture', line: 'Hello.' } },
      { op: 'set', fields: { title: 'Bakery Film' } },
    ]);
    if (!r.ok) throw new Error(r.error);
    const back = apply(r.project, r.inverse);
    if (!back.ok) throw new Error(back.error);
    expect(back.project.shots[0]).toMatchObject({ picture: 'picture of s1', line: '' });
    expect(back.project.title).toBe('Bakery');
  });
});

describe('apply: takes, references and project fields', () => {
  it('keeps every take and selects the one asked for; use_take null clears the choice', () => {
    const p = project({ shots: [shot('s1', { takes: [take('t1')] })] });
    const added = apply(p, [{ op: 'add_take', shot: 's1', take: take('t2'), use: true }]);
    if (!added.ok) throw new Error(added.error);
    expect(added.project.shots[0]!.takes.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(added.project.shots[0]!.still).toBe('t2');
    const chosen = apply(added.project, [{ op: 'use_take', shot: 's1', take: 't1', kind: 'still' }]);
    if (!chosen.ok) throw new Error(chosen.error);
    expect(chosen.project.shots[0]!.still).toBe('t1');
    const cleared = apply(chosen.project, [{ op: 'use_take', shot: 's1', take: null, kind: 'still' }]);
    if (!cleared.ok) throw new Error(cleared.error);
    expect(cleared.project.shots[0]!.still).toBeNull();
  });

  it('refuses a take that is not on the shot, or of the other kind', () => {
    const p = project({ shots: [shot('s1', { takes: [take('t1')] })] });
    expect(apply(p, [{ op: 'use_take', shot: 's1', take: 'zz', kind: 'still' }])).toEqual({
      ok: false,
      error: 'Shot "s1" has no take "zz". Its takes are: t1.',
    });
    expect(apply(p, [{ op: 'use_take', shot: 's1', take: 't1', kind: 'clip' }])).toEqual({
      ok: false,
      error: 'Take "t1" is a still, not a clip.',
    });
  });

  it('keeps a chosen take when the words change, and reports it as stale', () => {
    const t = take('t1', { prompt: 'picture of s1' });
    const s = shot('s1', { takes: [t], still: 't1' });
    expect(isStale(s, t)).toBe(false);
    const changed = apply(project({ shots: [s] }), [{ op: 'set_shot', id: 's1', fields: { picture: 'a dog on a bench' } }]);
    if (!changed.ok) throw new Error(changed.error);
    expect(changed.project.shots[0]!.still).toBe('t1');
    expect(isStale(changed.project.shots[0]!, t)).toBe(true);
  });

  it('sets the project fields and refuses bad colours and rates', () => {
    const r = apply(project(), [{ op: 'set', fields: { formats: ['16:9', '9:16'], brand: { accent: '#0ea5e9' }, voice: { rate: 150 } } }]);
    if (!r.ok) throw new Error(r.error);
    expect(r.project.formats).toEqual(['16:9', '9:16']);
    expect(r.project.brand.accent).toBe('#0ea5e9');
    expect(r.project.voice.rate).toBe(150);
    expect(apply(project(), [{ op: 'set', fields: { brand: { accent: 'blue' } } }])).toEqual({
      ok: false,
      error: 'A colour is a # and six hex digits, such as #0ea5e9.',
    });
    expect(apply(project(), [{ op: 'set', fields: { voice: { rate: 400 } } }])).toEqual({
      ok: false,
      error: 'The voice rate is 120 to 220 words a minute.',
    });
  });

  it('adds, changes and removes a reference, and removing it takes it off every shot', () => {
    const p = project({ shots: [shot('s1', { references: ['owner'] })] });
    const removed = apply(p, [{ op: 'remove_reference', id: 'owner' }]);
    if (!removed.ok) throw new Error(removed.error);
    expect(removed.project.shots[0]!.references).toEqual([]);
    const back = apply(removed.project, removed.inverse);
    if (!back.ok) throw new Error(back.error);
    expect(back.project.references[0]!.look).toBe('woman, 50s, apron');
    expect(back.project.shots[0]!.references).toEqual(['owner']);
  });
});

describe('parseOps', () => {
  it('accepts one object, aliases such as "add" and "edit", and reports an unknown op by name', () => {
    expect(parseOps({ op: 'add', shot: { picture: 'x' } })).toMatchObject({ ok: true, ops: [{ op: 'add_shot' }] });
    expect(parseOps([{ op: 'edit', id: 's1', move: 'pan_left' }])).toMatchObject({ ok: true, ops: [{ op: 'set_shot', id: 's1', fields: { move: 'pan_left' } }] });
    expect(parseOps([{ op: 'explode' }])).toEqual({
      ok: false,
      error: 'I do not know the change "explode". Use add_shot, set_shot, move_shot, remove_shot, duplicate_shot, add_take, use_take, set_reference, remove_reference or set.',
    });
  });
});

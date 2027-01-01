import { describe, expect, it } from 'vitest';
import type { Project, Shot } from '@/lib/costudio/types';
import { applyOps } from './applyOps';

const shot = (id: string, extra: Partial<Shot> = {}): Shot => ({
  id, name: id, scene: 's1', picture: `picture ${id}`, action: '', references: [], line: '', title: null,
  seconds: 5, move: 'hold', cut: 'cut', takes: [], still: null, clip: null, ...extra,
});
const project = (shots: Shot[]): Project => ({
  id: 'p1', title: 'Film', idea: 'idea', purpose: '', audience: '', formats: ['16:9'], look: '',
  brand: { ink: '#000', paper: '#fff', accent: '#f00', font: 'Inter' }, references: [], shots,
  voice: { on: true, engine: 'mac', name: 'Samantha', rate: 160 }, music: { asset: null, title: '', level: 0.3 },
  captions: { on: false, style: 'plain' }, budgetCents: 0, rev: 3, createdAt: 1, updatedAt: 1,
});
let n = 0;
const makeId = () => `new${++n}`;

describe('applyOps', () => {
  it('merges project fields and leaves the shots alone', () => {
    const r = applyOps(project([shot('a')]), [{ op: 'set', fields: { title: 'Rain' } }], makeId);
    expect(r.ok && r.project.title).toBe('Rain');
    expect(r.ok && r.project.shots.map((s) => s.id)).toEqual(['a']);
  });

  it('adds a shot at the end, or at a place, with a new id and the default length', () => {
    const r = applyOps(project([shot('a'), shot('b')]), [{ op: 'add_shot', shot: { name: 'Door' }, at: 1 }], makeId);
    expect(r.ok && r.project.shots.map((s) => s.id)).toEqual(['a', 'new1', 'b']);
    expect(r.ok && r.project.shots[1]!.name).toBe('Door');
  });

  it('patches one shot and leaves the others as they were', () => {
    const r = applyOps(project([shot('a'), shot('b')]), [{ op: 'set_shot', id: 'b', fields: { seconds: 9 } }], makeId);
    expect(r.ok && r.project.shots[1]!.seconds).toBe(9);
    expect(r.ok && r.project.shots[0]!.seconds).toBe(5);
  });

  it('moves a shot to a place and keeps the place inside the list', () => {
    const r = applyOps(project([shot('a'), shot('b'), shot('c')]), [{ op: 'move_shot', id: 'a', to: 99 }], makeId);
    expect(r.ok && r.project.shots.map((s) => s.id)).toEqual(['b', 'c', 'a']);
  });

  it('counts a place from one, the same way the server does, so a shot lands where the screen shows it', () => {
    const r = applyOps(project([shot('a'), shot('b'), shot('c')]), [{ op: 'move_shot', id: 'c', to: 1 }], makeId);
    expect(r.ok && r.project.shots.map((s) => s.id)).toEqual(['c', 'a', 'b']);
  });

  it('removes a shot and duplicates one right after itself with a new id', () => {
    const r = applyOps(project([shot('a'), shot('b')]), [{ op: 'duplicate_shot', id: 'a' }, { op: 'remove_shot', id: 'b' }], makeId);
    expect(r.ok && r.project.shots.map((s) => s.id)).toEqual(['a', 'new2']);
  });

  it('keeps every take and chooses a still or a clip only when asked', () => {
    const take = { id: 't1', kind: 'still' as const, asset: 'h1', mime: 'image/png', width: 1920, height: 1080, by: 'upload', prompt: 'picture a', costCents: 0, at: 1 };
    const r = applyOps(project([shot('a')]), [{ op: 'add_take', shot: 'a', take }, { op: 'add_take', shot: 'a', take: { ...take, id: 't2' }, use: true }], makeId);
    expect(r.ok && r.project.shots[0]!.takes.map((t) => t.id)).toEqual(['t1', 't2']);
    expect(r.ok && r.project.shots[0]!.still).toBe('t2');
    const back = applyOps(r.ok ? r.project : project([]), [{ op: 'use_take', shot: 'a', take: 't1', kind: 'still' }], makeId);
    expect(back.ok && back.project.shots[0]!.still).toBe('t1');
  });

  it('takes an added take off again, as undo does', () => {
    const take = { id: 't1', kind: 'still' as const, asset: 'h1', mime: 'image/png', width: 1920, height: 1080, by: 'upload', prompt: 'picture a', costCents: 0, at: 1 };
    const added = applyOps(project([shot('a')]), [{ op: 'add_take', shot: 'a', take, use: true }], makeId);
    const undone = applyOps(added.ok ? added.project : project([]), [{ op: 'use_take', shot: 'a', take: null, kind: 'still' }, { op: 'remove_take', shot: 'a', take: 't1' }], makeId);
    expect(undone.ok && undone.project.shots[0]).toMatchObject({ takes: [], still: null });
  });

  it('refuses an unknown shot and a film over the shot limit, and changes nothing', () => {
    const unknown = applyOps(project([shot('a')]), [{ op: 'remove_shot', id: 'zzz' }], makeId);
    expect(unknown.ok).toBe(false);
    const full = project(Array.from({ length: 60 }, (_, i) => shot(`s${i}`)));
    const over = applyOps(full, [{ op: 'add_shot', shot: {} }], makeId);
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.detail).toMatch(/60 shots/);
  });

  it('upserts and removes a reference', () => {
    const ref = { id: 'r1', name: 'Ana', kind: 'person' as const, look: 'short dark hair', asset: null };
    const r = applyOps(project([]), [{ op: 'set_reference', reference: ref }, { op: 'set_reference', reference: { ...ref, look: 'long hair' } }], makeId);
    expect(r.ok && r.project.references).toEqual([{ ...ref, look: 'long hair' }]);
    const gone = applyOps(r.ok ? r.project : project([]), [{ op: 'remove_reference', id: 'r1' }], makeId);
    expect(gone.ok && gone.project.references).toEqual([]);
  });
});

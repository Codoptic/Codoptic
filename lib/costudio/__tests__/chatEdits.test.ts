/**
 * Point 3, the deterministic part: the four chat requests that have an op, each as the ops the agent would send. Each is applied,
 * and its inverse brings the film back exactly (one undo step). The fifth request ("use the baker from the library") has no op in
 * the agent's tools and is not covered here.
 */
import { describe, expect, it } from 'vitest';
import { apply } from '../ops';
import { project, shot } from './fixtures';
import type { Take, Project } from '../types';

const clip = (id: string, seconds: number, trimFrom = 0): Take => ({ id, kind: 'clip', asset: `a-${id}`, mime: 'video/mp4', width: 1280, height: 720, seconds, trimFrom, by: 'upload', prompt: 'a window', costCents: 0, at: 1 });
const ids = () => {
  let n = 0;
  return () => `new${++n}`;
};
function film(): Project {
  return project({
    voice: { on: true, name: 'Samantha', rate: 170, level: 1 } as never,
    shots: [
      shot('s1', { seconds: 4, takes: [clip('c1', 10)], clip: 'c1', voice: null }),
      shot('s2', { seconds: 4, takes: [clip('c2', 10)], clip: 'c2', voice: null }),
      shot('s3', { seconds: 8, takes: [clip('c3', 10)], clip: 'c3', voice: null }),
    ],
  });
}
/** The film without its revision counter and time, which every change moves. */
const content = (p: Project) => ({ ...p, rev: 0, updatedAt: 1 });

function roundTrip(p: Project, ops: unknown[]) {
  const r = apply(p, ops, { newId: ids() });
  if (!r.ok) throw new Error(`REFUSED: ${r.error}`);
  const changed = (r as { project: Project }).project;
  // Undo is the inverse the store keeps, applied as the store applies it (internal ops).
  const back = apply(changed, (r as { inverse: unknown[] }).inverse, { newId: ids(), internal: true });
  if (!back.ok) throw new Error(`UNDO REFUSED: ${back.error}`);
  return { changed, restored: (back as { project: Project }).project };
}

describe('point 3: chat edits that have an op, and one undo each', () => {
  it('"Split shot 3 at 4 seconds" splits shot 3 and undo brings it back', () => {
    const { changed, restored } = roundTrip(film(), [{ op: 'split_shot', id: 's3', at: 4 }]);
    expect(changed.shots.length).toBe(4);
    expect(changed.shots[2]!.seconds).toBe(4);
    expect(content(restored)).toEqual(content(film()));
  });

  it('"Make the narrator quieter" lowers the film voice level and undo restores it', () => {
    const { changed, restored } = roundTrip(film(), [{ op: 'set', fields: { voice: { level: 0.5 } } }]);
    expect(changed.voice.level).toBe(0.5);
    expect(changed.voice.name).toBe('Samantha');
    expect(content(restored)).toEqual(content(film()));
  });

  it('"Start the clip two seconds later" moves the clip\'s start by two seconds and undo restores it', () => {
    const { changed, restored } = roundTrip(film(), [{ op: 'trim_shot', id: 's2', from: 2, to: 6 }]);
    const s = changed.shots[1]!;
    expect(s.seconds).toBe(4);
    expect(s.takes.find((t) => t.id === 'c2')!.trimFrom).toBe(2);
    expect(content(restored)).toEqual(content(film()));
  });

  it('"Give the second shot another voice" sets that shot\'s voice and undo restores it', () => {
    const { changed, restored } = roundTrip(film(), [{ op: 'set_shot', id: 's2', fields: { voice: 'Daniel' } }]);
    expect(changed.shots[1]!.voice).toBe('Daniel');
    expect(changed.shots[0]!.voice).toBeNull();
    expect(content(restored)).toEqual(content(film()));
  });
});

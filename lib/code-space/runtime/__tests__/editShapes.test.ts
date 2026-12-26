import { describe, expect, it } from 'vitest';
import { readEdits } from '../tools/editShapes';

/** Shapes taken from failed edit_file calls in recorded runs (mission rerun, 26 Dec 2026: one of them ended a two-hour run). */
describe('readEdits', () => {
  const edit = { path: 'a.ts', search: 'x', replace: 'y' };

  it('takes a reason sent as an edit of its own as the reason of the edit before it', () => {
    expect(readEdits([edit, { reason: 'why' }])).toEqual([{ ...edit, reason: 'why' }]);
    expect(readEdits([{ ...edit, reason: 'first' }, { reason: 'second' }])).toEqual([{ ...edit, reason: 'first' }]);
  });

  it('joins a search and its replacement sent apart', () => {
    expect(readEdits([{ path: 'a.ts', search: 'x' }, { path: 'a.ts', replace: 'y' }, edit])).toEqual([edit, edit]);
  });

  it('never joins pieces of different files, nor makes up a missing half', () => {
    const apart = [{ path: 'a.ts', search: 'x' }, { path: 'b.ts', replace: 'y' }];
    expect(readEdits(apart)).toEqual(apart);
    expect(readEdits([{ path: 'a.ts', search: 'x' }])).toEqual([{ path: 'a.ts', search: 'x' }]);
    expect(readEdits([{ path: 'a.ts', search: 'x' }, edit])).toEqual([{ path: 'a.ts', search: 'x' }, edit]);
  });

  it('reads a list sent as text, also when quotes in the code were not escaped', () => {
    expect(readEdits(JSON.stringify([edit]))).toEqual([edit]);
    const loose = String.raw`[{"path": "a.ts", "search": "s.replace(/[&<>\\""]/g, (c) => c)", "replace": "lines.push(` + '`<measure number="${b + 1}">`' + String.raw`);\nnext(\"a\");", "reason": "r"}]`;
    expect(readEdits(loose)).toEqual([{ path: 'a.ts', search: String.raw`s.replace(/[&<>\""]/g, (c) => c)`, replace: 'lines.push(`<measure number="${b + 1}">`);\nnext("a");', reason: 'r' }]);
  });

  it('answers null for text that holds no edits', () => {
    for (const value of [undefined, 'just do it', '[{"path": "a.ts", "search": "cut o', 7]) expect(readEdits(value)).toBeNull();
  });
});

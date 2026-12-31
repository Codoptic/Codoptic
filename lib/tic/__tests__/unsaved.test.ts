import { describe, expect, it } from 'vitest';
import type { Entry } from '../types';
import { unsavedNote } from '../unsaved';

const OPENS = new Set(['fetch_page', 'browse_open']);
const GOAL = 'Keep working until: “sources holds 15 notes, source-01.md to source-15.md”.';
let n = 0;
const did = (toolName: string, over: Partial<Entry> = {}): Entry => ({ id: `e${(n += 1)}`, at: n, role: 'tool', toolName, text: 'x', ...over }) as Entry;

describe('pages opened since a file was written', () => {
  it('says to write once four pages were opened and nothing was written', () => {
    expect(unsavedNote(GOAL, [did('fetch_page'), did('fetch_page')], OPENS)).toBeNull();
    expect(unsavedNote(GOAL, [did('fetch_page'), did('file_list'), did('fetch_page'), did('fetch_page')], OPENS)).toMatch(/opened 4 pages .* Write what you need/);
  });
  it('starts again after a file was written, and does not count a page or a file that failed', () => {
    const pages = [did('fetch_page'), did('fetch_page'), did('fetch_page')];
    expect(unsavedNote(GOAL, [...pages, did('file_write'), did('fetch_page')], OPENS)).toBeNull();
    expect(unsavedNote(GOAL, [...pages, did('file_write', { failed: true })], OPENS)).not.toBeNull();
    expect(unsavedNote(GOAL, [did('fetch_page', { failed: true }), did('fetch_page'), did('fetch_page')], OPENS)).toBeNull();
  });
  it('leaves a goal that asks for no file alone', () => {
    expect(unsavedNote('Keep working until: “I know which train to take”.', Array.from({ length: 9 }, () => did('fetch_page')), OPENS)).toBeNull();
  });
});

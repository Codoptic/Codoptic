import { describe, expect, it } from 'vitest';
import { SAME_FILE_NOTE_MS, SameFileWatch, sameFileNoteText } from '../helperWatch';

const MIN = 60_000;

describe('a helper that keeps changing one file with no check', () => {
  it('is noted once at thirty minutes, with its edit count, and is not ended', () => {
    const watch = new SameFileWatch();
    for (let minute = 0; minute < 30; minute += 2) watch.noteEdit('test/api.test.js', minute * MIN);
    expect(watch.due(SAME_FILE_NOTE_MS - 1)).toBeUndefined();
    const note = watch.due(SAME_FILE_NOTE_MS);
    expect(note).toEqual({ file: 'test/api.test.js', edits: 15, minutes: 30 });
    expect(watch.due(SAME_FILE_NOTE_MS + 10 * MIN)).toBeUndefined();
    expect(sameFileNoteText('h20', note!)).toBe('h20 has worked on test/api.test.js for 30 min: 15 edits, no test result yet. Nothing has been stopped. Wait for it, message it, or stop it.');
  });

  it('starts the count again at a check result', () => {
    const watch = new SameFileWatch();
    watch.noteEdit('a.ts', 0);
    watch.noteEdit('a.ts', MIN);
    watch.noteCheck();
    watch.noteEdit('a.ts', 20 * MIN);
    expect(watch.due(SAME_FILE_NOTE_MS)).toBeUndefined();
  });

  it('says nothing about a helper that edits several files once each, or edits one file once', () => {
    const spread = new SameFileWatch();
    for (let minute = 0; minute < 40; minute += 1) spread.noteEdit(`src/f${minute}.ts`, minute * MIN);
    expect(spread.due(40 * MIN)).toBeUndefined();
    const once = new SameFileWatch();
    once.noteEdit('a.ts', 0);
    expect(once.due(40 * MIN)).toBeUndefined();
  });
});

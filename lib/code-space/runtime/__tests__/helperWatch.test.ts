import { describe, expect, it } from 'vitest';
import { SAME_FILE_NOTE_MS, SameFileWatch, pathsWritten, sameFileNoteText } from '../helperWatch';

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

describe('each file has its own start, and the paths a write names are all counted', () => {
  it('does not report a file that was edited twice in the last minute for thirty minutes', () => {
    const watch = new SameFileWatch();
    watch.noteEdit('old.ts', 0);
    watch.noteEdit('old.ts', MIN);
    watch.noteEdit('new.ts', 29 * MIN);
    watch.noteEdit('new.ts', 30 * MIN);
    const note = watch.due(30 * MIN);
    expect(note?.file).toBe('old.ts');
    expect(watch.due(31 * MIN)).toBeUndefined();
    expect(watch.due(SAME_FILE_NOTE_MS + 29 * MIN)?.file).toBe('new.ts');
  });

  it('names every path of an edit_file edits list and of a create_files files list', () => {
    expect(pathsWritten('edit_file', { edits: [{ path: './src/a.ts', search: 'x', replace: 'y' }, { path: 'src/b.ts' }] })).toEqual(['src/a.ts', 'src/b.ts']);
    expect(pathsWritten('create_files', { files: [{ path: 'c.ts', content: '' }] })).toEqual(['c.ts']);
    expect(pathsWritten('edit_file', { file_path: 'd.ts' })).toEqual(['d.ts']);
    expect(pathsWritten('run_command', { path: 'x.ts' })).toEqual([]);
  });
});

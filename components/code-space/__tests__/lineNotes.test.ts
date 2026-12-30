import { beforeEach, describe, expect, it } from 'vitest';
import { unifiedDiff } from '@/lib/code-space/lineDiff';
import { commentRows, lineNoteMessage, noteStatus, selectionRows } from '../lineNotes';
import { addLineNote, clearLineNotes, editLineNote, getLineNotes, publishDiffs, removeLineNote, takeLineNoteMessage, withLineNotes } from '../lineNotesStore';

const before = 'a\nb\nc\n';
const after = 'a\nB\nc\n';
const diff = unifiedDiff('src/a.ts', before, after);

describe('line notes: rows and selection', () => {
  it('numbers added and unchanged lines by the new file, and removed lines by the place they were taken from', () => {
    expect(commentRows(diff).map((row) => [row.line, row.text])).toEqual([
      [1, 'a'],
      [2, 'b'],
      [2, 'B'],
      [3, 'c'],
    ]);
  });

  it('selects a range between two rows, in either direction, and ignores gaps', () => {
    const rows = commentRows(diff);
    expect(selectionRows(rows, 2, 0).map((row) => row.text)).toEqual(['a', 'b', 'B']);
    expect(selectionRows(rows, 3, 3).map((row) => row.text)).toEqual(['c']);
  });
});

describe('line notes: status against the current change', () => {
  const note = { id: 'n', path: 'src/a.ts', from: 2, to: 2, quoted: [{ line: 2, text: 'B' }], text: 'x' };

  it('is current while the quoted line is still in the diff', () => {
    expect(noteStatus(note, diff)).toBe('current');
  });

  it('says the line changed when the same line now says something else', () => {
    const later = unifiedDiff('src/a.ts', before, 'a\nZ\nc\n');
    expect(noteStatus(note, later)).toBe('changed');
  });

  it('says gone when the file is no longer in the change at all', () => {
    expect(noteStatus(note, undefined)).toBe('gone');
  });
});

describe('line notes: the message sent with the next message', () => {
  beforeEach(() => clearLineNotes());

  it('sends file, line range, quoted lines and the note, under the same opening as the phone', () => {
    const notes = [{ id: 'n', path: 'src/a.ts', from: 2, to: 3, quoted: [{ line: 2, text: 'B' }, { line: 3, text: 'c' }], text: 'Use a constant.' }];
    const message = lineNoteMessage(notes, new Map([['src/a.ts', diff]]));
    expect(message.startsWith('My comments on your changes. Deal with each one, then tell me what you did about it.')).toBe(true);
    expect(message).toContain('1. src/a.ts, lines 2-3');
    expect(message).toContain('```\nB\nc\n```');
    expect(message.endsWith('Use a constant.')).toBe(true);
  });

  it('does not point at a line that has changed since the note', () => {
    const notes = [{ id: 'n', path: 'src/a.ts', from: 2, to: 2, quoted: [{ line: 2, text: 'B' }], text: 'Rename it.' }];
    const message = lineNoteMessage(notes, new Map([['src/a.ts', unifiedDiff('src/a.ts', before, 'a\nZ\nc\n')]]));
    expect(message).toContain('src/a.ts (this line has changed since the note, so no line is given)');
    expect(message).not.toContain('line 2');
  });

  it('keeps the fence longer than any backtick run in the quoted code', () => {
    const notes = [{ id: 'n', path: 'a.md', from: 1, to: 1, quoted: [{ line: 1, text: 'x ``` y' }], text: 'ok' }];
    expect(lineNoteMessage(notes, new Map([['a.md', unifiedDiff('a.md', '', 'x ``` y\n')]]))).toContain('````\nx ``` y\n````');
  });

  it('puts the notes in front of the words sent, and leaves the words alone when there are no notes', () => {
    expect(withLineNotes('hello')).toBe('hello');
    addLineNote({ path: 'src/a.ts', from: 2, to: 2, quoted: [{ line: 2, text: 'B' }], text: 'Keep it.' });
    const sent = withLineNotes('Please tidy this up');
    expect(sent.startsWith('My comments on your changes.')).toBe(true);
    expect(sent.endsWith('Keep it.\n\nPlease tidy this up')).toBe(true);
    expect(getLineNotes()).toEqual([]);
  });

  it('takes the notes once, so they go with one message only', () => {
    addLineNote({ path: 'src/a.ts', from: 2, to: 2, quoted: [{ line: 2, text: 'B' }], text: 'Once.' });
    publishDiffs(new Map([['src/a.ts', diff]]));
    expect(takeLineNoteMessage()).toContain('Once.');
    expect(getLineNotes()).toEqual([]);
    expect(takeLineNoteMessage()).toBe('');
  });
});

describe('line notes: the list above the message box', () => {
  beforeEach(() => clearLineNotes());

  it('adds, edits and removes a note, and trims its text', () => {
    const id = addLineNote({ path: 'src/a.ts', from: 2, to: 2, quoted: [{ line: 2, text: 'B' }], text: '  first  ' }) ?? '';
    expect(id).not.toBe('');
    expect(getLineNotes()[0]?.text).toBe('first');
    editLineNote(id, 'second');
    expect(getLineNotes()[0]?.text).toBe('second');
    removeLineNote(id);
    expect(getLineNotes()).toEqual([]);
  });

  it('refuses an empty note', () => {
    expect(addLineNote({ path: 'a.ts', from: 1, to: 1, quoted: [{ line: 1, text: 'x' }], text: '   ' })).toBeNull();
    expect(getLineNotes()).toEqual([]);
  });
});

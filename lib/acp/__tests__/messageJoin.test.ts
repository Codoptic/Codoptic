import { describe, expect, it } from 'vitest';
import { TurnTextJoiner } from '../server/messageJoin';

// V4 point 2 in the editor: the same rule the terminal uses (textAnswer). Pieces are fed as the run streams them.
function joined(messages: Array<string[]>): string {
  const joiner = new TurnTextJoiner();
  let out = '';
  for (const pieces of messages) {
    pieces.forEach((piece, index) => {
      for (const sent of joiner.push(index === 0, piece)) out += sent;
    });
  }
  for (const sent of joiner.end()) out += sent;
  return out;
}

describe('editor turn text: repeated messages and blank lines', () => {
  it('does not show a final answer twice when it repeats the text before it', () => {
    expect(joined([['OK.'], ['OK.']])).toBe('OK.');
  });

  it('does not show a repeated final answer twice when it arrives in several pieces', () => {
    expect(joined([['OK', '.'], ['O', 'K', '.']])).toBe('OK.');
  });

  it('separates a message that says something else from the text before it with a blank line', () => {
    expect(joined([['Checking the file.'], ['The file exports a equal to 1.']])).toBe('Checking the file.\n\nThe file exports a equal to 1.');
  });

  it('keeps the new text of a final answer that starts like the one before it', () => {
    expect(joined([['Done.'], ['Done. Two files changed.']])).toBe('Done.\n\nDone. Two files changed.');
  });

  it('shows a short message that is only the start of the one before it', () => {
    expect(joined([['OK.'], ['OK']])).toBe('OK.\n\nOK');
  });

  it('shows a message that is the same as the one two before it, after a different one', () => {
    expect(joined([['Looking.'], ['Found it.'], ['Looking.']])).toBe('Looking.\n\nFound it.\n\nLooking.');
  });

  it('sends nothing for a turn with no text', () => {
    expect(joined([])).toBe('');
  });
});

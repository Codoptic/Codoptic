import { describe, expect, it } from 'vitest';
import { TodoBoard } from '../todoBoard';

describe('TodoBoard', () => {
  it('keeps the text when an update only changes done (explicit undefined text)', () => {
    const board = new TodoBoard('r');
    board.write([{ id: '1', text: 'Add backorder option' }]);
    const updated = board.update('1', { text: undefined, done: true });
    expect(updated).toMatchObject({ text: 'Add backorder option', done: true });
    expect(board.format()).toContain('1: Add backorder option');
    expect(board.format()).not.toContain('undefined');
  });

  it('write replaces the list instead of merging into stale items', () => {
    const board = new TodoBoard('r');
    board.write([{ id: 'a', text: 'First' }, { id: 'b', text: 'Second' }]);
    board.write([{ id: 'b', text: 'Second', done: true }, { id: 'c', text: 'Third' }]);
    expect(board.list().map((item) => item.id)).toEqual(['b', 'c']);
    expect(board.list()[0]?.done).toBe(true);
  });

  it('ignores an empty or textless write rather than wiping the board', () => {
    const board = new TodoBoard('r');
    board.write([{ id: 'a', text: 'Keep me' }]);
    board.write([]);
    board.write([{ id: 'z', text: '   ' }]);
    expect(board.list().map((item) => item.id)).toEqual(['a']);
  });

  it('still lets update rewrite the text', () => {
    const board = new TodoBoard('r');
    board.write([{ id: '1', text: 'Old' }]);
    expect(board.update('1', { text: 'New' })?.text).toBe('New');
    expect(board.update('missing', { done: true })).toBeNull();
  });
});

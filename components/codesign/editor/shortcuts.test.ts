import { describe, expect, it } from 'vitest';
import { actionFor } from './shortcuts';

const key = (k: string, extra: Partial<Parameters<typeof actionFor>[0]> = {}) => ({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, inField: false, ...extra });

describe('actionFor', () => {
  it('undoes and redoes with the platform modifier, and not while a text field has focus', () => {
    expect(actionFor(key('z', { metaKey: true }))).toBe('undo');
    expect(actionFor(key('z', { ctrlKey: true, shiftKey: true }))).toBe('redo');
    expect(actionFor(key('z', { metaKey: true, inField: true }))).toBeNull();
  });

  it('fits the page with Shift+1 and goes to 100 per cent with Shift+0', () => {
    expect(actionFor(key('!', { shiftKey: true }))).toBe('fit');
    expect(actionFor(key(')', { shiftKey: true }))).toBe('actual');
    expect(actionFor(key('+'))).toBe('zoom-in');
    expect(actionFor(key('-'))).toBe('zoom-out');
  });

  it('holds space to pan, and ignores the keys that are not ours', () => {
    expect(actionFor(key(' '))).toBe('pan-hold');
    expect(actionFor(key('q'))).toBeNull();
  });
});

import { editActionFor, nudgeFor, selectAllFor } from './shortcuts';

describe('editActionFor', () => {
  it('deletes, duplicates, copies and pastes the selection', () => {
    expect(editActionFor(key('Backspace'))).toBe('delete');
    expect(editActionFor(key('Delete'))).toBe('delete');
    expect(editActionFor(key('d', { metaKey: true }))).toBe('duplicate');
    expect(editActionFor(key('c', { metaKey: true }))).toBe('copy');
    expect(editActionFor(key('v', { ctrlKey: true }))).toBe('paste');
  });

  it('leaves Backspace alone inside a text field', () => {
    expect(editActionFor(key('Backspace', { inField: true }))).toBeNull();
  });
});

describe('nudgeFor', () => {
  it('moves the selection by one pixel with an arrow, and by ten with Shift', () => {
    expect(nudgeFor(key('ArrowLeft'))).toEqual({ dx: -1, dy: 0 });
    expect(nudgeFor(key('ArrowDown', { shiftKey: true }))).toEqual({ dx: 0, dy: 10 });
    expect(nudgeFor(key('ArrowUp', { inField: true }))).toBeNull();
    expect(nudgeFor(key('a'))).toBeNull();
  });
});

describe('selectAllFor', () => {
  it('selects all with Cmd or Ctrl plus A, but not inside a text field', () => {
    expect(selectAllFor(key('a', { metaKey: true }))).toBe(true);
    expect(selectAllFor(key('A', { ctrlKey: true }))).toBe(true);
    expect(selectAllFor(key('a', { metaKey: true, inField: true }))).toBe(false);
    expect(selectAllFor(key('a'))).toBe(false);
  });
});

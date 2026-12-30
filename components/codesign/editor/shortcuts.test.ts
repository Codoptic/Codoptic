import { describe, expect, it } from 'vitest';
import { actionFor, boardJumpFor, insertFor, insertMenuFor } from './shortcuts';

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

describe('editActionFor: arranging elements', () => {
  it('groups with Cmd+G, ungroups with Shift+Cmd+G, and locks with Shift+Cmd+L', () => {
    expect(editActionFor(key('g', { metaKey: true }))).toBe('group');
    expect(editActionFor(key('G', { metaKey: true, shiftKey: true }))).toBe('ungroup');
    expect(editActionFor(key('L', { metaKey: true, shiftKey: true }))).toBe('lock');
  });

  it('moves the layer forward with Cmd+] and back with Cmd+[', () => {
    expect(editActionFor(key(']', { metaKey: true }))).toBe('forward');
    expect(editActionFor(key('[', { ctrlKey: true }))).toBe('back');
  });

  it('leaves these keys to a text field while it has focus', () => {
    expect(editActionFor(key('g', { metaKey: true, inField: true }))).toBeNull();
  });
});

describe('insertFor', () => {
  it('picks a text, rectangle, circle, line or arrow with T, R, O, L and A, and not while typing or with a modifier', () => {
    expect(insertFor(key('t'))).toBe('text');
    expect(insertFor(key('R'))).toBe('rectangle');
    expect(insertFor(key('o'))).toBe('circle');
    expect(insertFor(key('l'))).toBe('line');
    expect(insertFor(key('a'))).toBe('arrow');
    expect(insertFor(key('t', { inField: true }))).toBeNull();
    expect(insertFor(key('t', { metaKey: true }))).toBeNull();
  });
});

describe('boardJumpFor', () => {
  it('jumps to the next board with Option and right or down, and back with left or up', () => {
    expect(boardJumpFor(key('ArrowRight', { altKey: true }))).toBe('next');
    expect(boardJumpFor(key('ArrowDown', { altKey: true }))).toBe('next');
    expect(boardJumpFor(key('ArrowLeft', { altKey: true }))).toBe('prev');
    expect(boardJumpFor(key('ArrowUp', { altKey: true }))).toBe('prev');
  });

  it('leaves plain arrows to nudging, and a text field to its own keys', () => {
    expect(boardJumpFor(key('ArrowRight'))).toBeNull();
    expect(boardJumpFor(key('ArrowRight', { altKey: true, inField: true }))).toBeNull();
  });
});

describe('insertMenuFor', () => {
  it('opens the Insert menu on a bare I, and not while typing or with a modifier', () => {
    const base = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, inField: false };
    expect(insertMenuFor({ ...base, key: 'i' })).toBe(true);
    expect(insertMenuFor({ ...base, key: 'I', shiftKey: true })).toBe(false);
    expect(insertMenuFor({ ...base, key: 'i', inField: true })).toBe(false);
    expect(insertMenuFor({ ...base, key: 'i', metaKey: true })).toBe(false);
  });
});

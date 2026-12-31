import { describe, expect, it } from 'vitest';
import { shortcutFor } from './shortcuts';

const key = (k: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }> = {}, target = 'DIV') => ({
  key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, targetTag: target, ...extra,
});

describe('shortcutFor', () => {
  it('plays with Space and steps shots with the arrows when the focus is not in a box', () => {
    expect(shortcutFor(key(' '))).toBe('play');
    expect(shortcutFor(key('ArrowRight'))).toBe('next');
    expect(shortcutFor(key('ArrowLeft'))).toBe('previous');
  });

  it('leaves Space and the arrows to a text box, a select and a button', () => {
    expect(shortcutFor(key(' ', {}, 'TEXTAREA'))).toBeNull();
    expect(shortcutFor(key('ArrowLeft', {}, 'INPUT'))).toBeNull();
    expect(shortcutFor(key(' ', {}, 'BUTTON'))).toBeNull();
  });

  it('takes back and puts back with Cmd or Ctrl, even in a box', () => {
    expect(shortcutFor(key('z', { metaKey: true }, 'TEXTAREA'))).toBe('undo');
    expect(shortcutFor(key('z', { ctrlKey: true }))).toBe('undo');
    expect(shortcutFor(key('z', { metaKey: true, shiftKey: true }))).toBe('redo');
    expect(shortcutFor(key('y', { ctrlKey: true }))).toBe('redo');
  });

  it('gives nothing for a plain letter', () => {
    expect(shortcutFor(key('a'))).toBeNull();
  });
});

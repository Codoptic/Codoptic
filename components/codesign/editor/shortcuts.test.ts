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

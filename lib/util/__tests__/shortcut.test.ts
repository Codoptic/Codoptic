import { describe, expect, it } from 'vitest';
import { shortcutText } from '../shortcut';

describe('shortcutText', () => {
  it('writes Mac shortcuts with the Mac keys, and leaves other platforms as written', () => {
    expect(shortcutText('Ctrl+Shift+Z', true)).toBe('⌘⇧Z');
    expect(shortcutText('Ctrl+S', true)).toBe('⌘S');
    expect(shortcutText('Ctrl+Shift+Z', false)).toBe('Ctrl+Shift+Z');
  });
});

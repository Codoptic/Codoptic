import { describe, expect, it } from 'vitest';
import { CARBON, clashesFor, parseShortcut, shortcutLabel } from '../shortcut';

describe('the ask box shortcut', () => {
  it('reads Option+Space as the default, with the Carbon key code and modifier bits', () => {
    const parsed = parseShortcut('option+space');
    expect(parsed).toEqual({ ok: true, keyCode: 49, modifiers: CARBON.option, label: '⌥Space', clashes: [] });
  });

  it('accepts symbols, short names and any order', () => {
    expect(parseShortcut('⌃⌥K')).toMatchObject({ ok: true, keyCode: 40, modifiers: CARBON.control | CARBON.option });
    expect(parseShortcut('Alt + Cmd + j')).toMatchObject({ ok: true, keyCode: 38, modifiers: CARBON.option | CARBON.command });
    expect(parseShortcut('control+f5')).toMatchObject({ ok: true, keyCode: 96, modifiers: CARBON.control });
  });

  it('refuses a bare key, Shift alone, two keys and unknown words', () => {
    expect(parseShortcut('space')).toMatchObject({ ok: false });
    expect(parseShortcut('shift+a')).toMatchObject({ ok: false });
    expect(parseShortcut('option+a+b')).toMatchObject({ ok: false });
    expect(parseShortcut('option+banana')).toMatchObject({ ok: false });
    expect(parseShortcut('')).toMatchObject({ ok: false });
  });

  it('warns when the shortcut clashes with Spotlight, input sources or Finder search', () => {
    expect(clashesFor(parseShortcut('command+space'))[0]).toMatch(/Spotlight/);
    expect(clashesFor(parseShortcut('control+space'))[0]).toMatch(/input source/i);
    expect(clashesFor(parseShortcut('option+command+space'))[0]).toMatch(/Finder/);
  });

  it('warns about a Command letter that most apps already use, and not about Option+Space', () => {
    expect(clashesFor(parseShortcut('command+q'))[0]).toMatch(/apps/);
    expect(clashesFor(parseShortcut('option+space'))).toEqual([]);
  });

  it('labels a shortcut in Mac order', () => {
    expect(shortcutLabel(CARBON.control | CARBON.option | CARBON.shift | CARBON.command, 49)).toBe('⌃⌥⇧⌘Space');
  });
});

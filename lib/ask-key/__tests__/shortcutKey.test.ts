import { describe, expect, it } from 'vitest';
import { shortcutFromKeys } from '../shortcutKey';
import { parseShortcut } from '../shortcut';

const press = (over: Partial<Parameters<typeof shortcutFromKeys>[0]>) => ({ code: 'Space', key: ' ', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...over });

describe('recording a shortcut in the settings field', () => {
  it('turns the keys pressed into the words the shortcut reader takes', () => {
    expect(shortcutFromKeys(press({ altKey: true }))).toBe('option+space');
    expect(shortcutFromKeys(press({ code: 'KeyK', key: 'Ëš', altKey: true, ctrlKey: true }))).toBe('control+option+k');
    expect(shortcutFromKeys(press({ code: 'F5', key: 'F5', metaKey: true, shiftKey: true }))).toBe('shift+command+f5');
    expect(parseShortcut(shortcutFromKeys(press({ code: 'Digit7', key: '&', altKey: true }))!)).toMatchObject({ ok: true });
  });

  it('records nothing while only a modifier is held, or for a key it does not know', () => {
    expect(shortcutFromKeys(press({ code: 'MetaLeft', key: 'Meta', metaKey: true }))).toBeNull();
    expect(shortcutFromKeys(press({ code: 'Enter', key: 'Enter', altKey: true }))).toBeNull();
  });
});

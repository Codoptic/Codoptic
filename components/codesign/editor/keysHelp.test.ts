import { describe, expect, it } from 'vitest';
import { helpFor, type KeyInput } from './shortcuts';
import { KEY_GROUPS } from './keysHelp';

const key = (k: string, extra: Partial<KeyInput> = {}): KeyInput => ({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, inField: false, ...extra });

describe('helpFor', () => {
  it('opens the help sheet with a question mark, and not while typing', () => {
    expect(helpFor(key('?', { shiftKey: true }))).toBe(true);
    expect(helpFor(key('?', { shiftKey: true, inField: true }))).toBe(false);
    expect(helpFor(key('a'))).toBe(false);
  });
});

describe('KEY_GROUPS', () => {
  const rows = KEY_GROUPS.flatMap((g) => g.rows);
  it('lists the keys a person can press, with a plain sentence for each', () => {
    expect(KEY_GROUPS.length).toBeGreaterThanOrEqual(4);
    for (const [keys, text] of rows) {
      expect(keys.length).toBeGreaterThan(0);
      expect(text.length).toBeGreaterThan(3);
    }
  });

  it('names the insert, board and arrange keys that the editor really handles', () => {
    const keys = rows.map(([k]) => k);
    for (const k of ['T', 'R', 'O', 'L', 'A', 'I', '⌥ ←', '⌘G', '⇧⌘G', '⌘]', '⌘[', '⇧⌘L', '?']) expect(keys).toContain(k);
  });

  it('names every insert key the Insert menu shows, so the sheet is complete', () => {
    const insertRow = rows.find(([k]) => k === 'I');
    expect(insertRow).toBeDefined();
    for (const letter of ['P ', 'I ', 'B ', 'N ', 'D ', 'G ']) expect(insertRow![1]).toContain(letter);
  });
});

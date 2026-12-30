/**
 * The ask box's shortcut: read from the words the person types, checked for clashes, and turned into the numbers the
 * Carbon hot-key call takes (a virtual key code and modifier bits). Pure, so the rules are tested without a Mac.
 */

/** Carbon modifier bits (Events.h). */
export const CARBON = { command: 256, shift: 512, option: 2048, control: 4096 } as const;

/** Virtual key codes (HIToolbox Events.h), for keys a person would put on a shortcut. */
const KEY_CODES: Record<string, number> = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23, '9': 25, '7': 26, '8': 28, '0': 29,
  o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
  space: 49,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
};

const KEY_LABELS: Record<number, string> = { 49: 'Space' };
const MODIFIER_WORDS: Record<string, number> = {
  cmd: CARBON.command, command: CARBON.command, '⌘': CARBON.command,
  opt: CARBON.option, option: CARBON.option, alt: CARBON.option, '⌥': CARBON.option,
  ctrl: CARBON.control, control: CARBON.control, '⌃': CARBON.control,
  shift: CARBON.shift, '⇧': CARBON.shift,
};

export type ParsedShortcut =
  | { ok: true; keyCode: number; modifiers: number; label: string; clashes: string[] }
  | { ok: false; reason: string };

/** The label in Mac order: Control, Option, Shift, Command, then the key. */
export function shortcutLabel(modifiers: number, keyCode: number): string {
  const marks = [[CARBON.control, '⌃'], [CARBON.option, '⌥'], [CARBON.shift, '⇧'], [CARBON.command, '⌘']] as const;
  const prefix = marks.filter(([bit]) => (modifiers & bit) !== 0).map(([, mark]) => mark).join('');
  const key = KEY_LABELS[keyCode] ?? [...Object.entries(KEY_CODES)].find(([, code]) => code === keyCode)?.[0]?.toUpperCase() ?? '?';
  return `${prefix}${key.length === 1 ? key : key.replace(/^f(\d+)$/, 'F$1')}`;
}

/** Reads a shortcut such as "option+space", "⌃⌥K" or "Alt + Cmd + j". Needs one key and at least one of Command, Option or Control. */
export function parseShortcut(text: string): ParsedShortcut {
  const parts = text.trim().toLowerCase().split(/\s*\+\s*|\s+/).filter(Boolean);
  // A symbol written next to a key has no separator: split "⌃⌥k" into its marks.
  const expanded = parts.flatMap((part) => (/^[⌘⌥⌃⇧]+./u.test(part) ? [...part.match(/[⌘⌥⌃⇧]|.+$/gu) ?? []] : [part]));
  let modifiers = 0;
  const keys: string[] = [];
  for (const part of expanded) {
    const bit = MODIFIER_WORDS[part];
    if (bit !== undefined) modifiers |= bit;
    else keys.push(part);
  }
  if (keys.length !== 1) return { ok: false, reason: 'Use one key with Command, Option or Control, such as Option+Space.' };
  const key = keys[0] ?? '';
  const keyCode = KEY_CODES[key];
  if (keyCode === undefined) return { ok: false, reason: `Codoptic does not know the key "${key}". Try a letter, a number, Space or F1 to F12.` };
  if ((modifiers & (CARBON.command | CARBON.option | CARBON.control)) === 0) {
    return { ok: false, reason: 'Add Command, Option or Control. A shortcut with Shift alone, or no modifier, would type over your work.' };
  }
  const shortcut = { keyCode, modifiers, label: shortcutLabel(modifiers, keyCode) };
  return { ok: true, ...shortcut, clashes: clashesFor({ ok: true, ...shortcut, clashes: [] }) };
}

/** What else on a Mac uses this shortcut, in plain words. An empty list means nothing known clashes. */
export function clashesFor(parsed: ParsedShortcut): string[] {
  if (!parsed.ok) return [];
  const { keyCode, modifiers, label } = parsed;
  const has = (bit: number) => (modifiers & bit) !== 0;
  const exact = (...bits: number[]) => bits.reduce((sum, bit) => sum + bit, 0) === modifiers;
  if (keyCode === 49 && exact(CARBON.command)) return [`${label} opens Spotlight. Pick another shortcut, or change Spotlight's shortcut in System Settings, Keyboard.`];
  if (keyCode === 49 && exact(CARBON.control)) return [`${label} switches input sources by default. Pick another shortcut, or change it in System Settings, Keyboard.`];
  if (keyCode === 49 && exact(CARBON.option, CARBON.command)) return [`${label} opens the Finder search window. Pick another shortcut.`];
  if (has(CARBON.command) && !has(CARBON.option) && !has(CARBON.control) && keyCode < 49) {
    return [`Many apps use ${label}. While the ask box has this shortcut, those apps will not get it.`];
  }
  return [];
}

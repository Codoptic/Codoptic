/** Mac users press Cmd, where the label says Ctrl. Both keys work in the app, so the label follows the platform. */
export function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
}

const MAC_KEYS: Record<string, string> = { Ctrl: '⌘', Shift: '⇧', Alt: '⌥' };

/** A shortcut as the platform writes it: ⌘⇧Z on a Mac, Ctrl+Shift+Z elsewhere. */
export function shortcutText(shortcut: string, mac: boolean = isMacPlatform()): string {
  if (!mac) return shortcut;
  return shortcut
    .split('+')
    .map((key) => MAC_KEYS[key] ?? key)
    .join('');
}

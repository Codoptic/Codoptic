/** The shortcut as the person presses it in the settings field, written the way parseShortcut reads it. Null while only a modifier is down. */
export function shortcutFromKeys(event: { code: string; key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean }): string | null {
  const { code, key } = event;
  if (['Meta', 'Control', 'Alt', 'Shift', 'OS'].includes(key)) return null;
  let name: string | null = null;
  if (/^Key[A-Z]$/.test(code)) name = code.slice(3).toLowerCase();
  else if (/^Digit[0-9]$/.test(code)) name = code.slice(5);
  else if (code === 'Space') name = 'space';
  else if (/^F([1-9]|1[0-2])$/.test(key)) name = key.toLowerCase();
  if (!name) return null;
  const parts: string[] = [];
  if (event.ctrlKey) parts.push('control');
  if (event.altKey) parts.push('option');
  if (event.shiftKey) parts.push('shift');
  if (event.metaKey) parts.push('command');
  return [...parts, name].join('+');
}

/** Marks that change the order or the look of text without being seen: direction marks, zero-width characters, other controls. */
const UNSEEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

function shown(text: string): string {
  return text.replace(/\r\n/g, '\n').replace(UNSEEN, (mark) => `[U+${mark.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}]`);
}

/**
 * The arguments of a card's call as the person reads them before allowing it. Nothing is left out: the box scrolls. Short values come first,
 * so a long text can't push the recipient out of sight. A further line of a value is indented, so it can't pass for another argument, and a
 * mark that can't be seen is spelled out.
 */
export function readableArgs(args: Record<string, unknown>): string {
  const entries = Object.entries(args).map(([key, value]) => ({ key: shown(key).replace(/\n/g, ' '), text: shown(typeof value === 'string' ? value : JSON.stringify(value)) }));
  if (entries.length === 0) return 'No arguments.';
  entries.sort((a, b) => Number(isLong(a.text)) - Number(isLong(b.text)));
  const lines = entries.map(({ key, text }) => `${key}: ${text.replace(/\n/g, '\n    │ ')}`).join('\n');
  return entries.some(({ text }) => isLong(text)) ? `${entries.length === 1 ? 'One argument' : `${entries.length} arguments`}, long: scroll to read all of it.\n${lines}` : lines;
}

function isLong(text: string): boolean {
  return text.length > 300 || text.split('\n').length > 6;
}

/** What a key does while a text element's words are open for editing. Escape keeps the change, as the brief asks. */
export type TextKeyAction = 'save' | 'newline' | 'none';

export function textEditKey(key: string, shift: boolean): TextKeyAction {
  if (key === 'Escape') return 'save';
  if (key === 'Enter') return shift ? 'newline' : 'save';
  return 'none';
}

/** The words of a paste, without the styling: line ends become one kind, tabs and no-break spaces become spaces, hidden characters go. */
export function plainWords(pasted: string): string {
  return pasted
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200b\u200c\u200d\ufeff]/g, '')
    .replace(/[\t\u00a0]/g, ' ');
}

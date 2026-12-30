/**
 * The "Put it back" card after a tidy-up: how many files moved, what was left as it was and why, and how to undo. Written as
 * Markdown, so the chat apps show it through the same outbound renderer as any other reply. On the Mac the same words come
 * with a "Put it back" choice under them.
 */
import type { Skipped } from './plan';
import { UNDO_DAYS } from './apply';

export const PUT_BACK = 'Put it back';
const SHOWN = 8;

export function tidyCardText(input: { folder: string; moved: number; left: Skipped[]; trashed?: number; trashFellBack?: number }): string {
  const count = `${input.moved} ${input.moved === 1 ? 'file' : 'files'}`;
  const lines = [`**Tidied ${count} in ${input.folder}.**`];
  if (input.trashFellBack) lines.push(`The Mac’s Trash refused Tic, so ${input.trashFellBack} ${input.trashFellBack === 1 ? 'duplicate' : 'duplicates'} went to _Duplicates instead. Allow Tic in Privacy & Security to use the Trash.`);
  if (input.trashed) lines.push(`${input.trashed} ${input.trashed === 1 ? 'duplicate' : 'duplicates'} went to the Trash. ${PUT_BACK} brings ${input.trashed === 1 ? 'it' : 'them'} back; the Trash is not emptied.`);
  if (input.left.length) {
    lines.push(`Left as they were, not moved: ${input.left.length}.`);
    for (const item of input.left.slice(0, SHOWN)) lines.push(`- "${item.name}": ${item.why}`);
    if (input.left.length > SHOWN) lines.push(`- and ${input.left.length - SHOWN} more`);
  }
  if (input.left.length) lines.push('');
  lines.push(`Changed files stay where they are. Reply **${PUT_BACK}** to undo this for ${UNDO_DAYS} days; a file changed since it moved is left where it is.`);
  return lines.join('\n');
}

/** The choice shown under the card on the Mac. Chat apps read the words in the card instead. */
export const PUT_BACK_CHOICES = { options: [PUT_BACK], multi: false } as const;

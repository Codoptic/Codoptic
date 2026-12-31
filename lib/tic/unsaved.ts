/**
 * Pages a goal has opened since it last wrote a file. In a trial (31 Dec 2026) a model opened the same ten pages three times over and
 * wrote nothing down, because by the time it came to write, the pages had dropped out of its view.
 */
import type { Entry } from './types';

const WRITES: ReadonlySet<string> = new Set(['file_write', 'file_edit', 'file_append', 'make_document', 'change_document']);
/** How many pages may be opened before the model is told to write. */
const PAGES_BEFORE_WRITING = 4;
const NAMES_A_FILE = /\b[\w-]+\.(?:md|txt|csv|json|html?|docx|xlsx|pptx|pdf)\b/i;

/** What to add to a page's result, or null. `goal` is the goal's own words: one that asks for no file is left alone. */
export function unsavedNote(goal: string, thread: readonly Entry[], opens: ReadonlySet<string>): string | null {
  if (!NAMES_A_FILE.test(goal)) return null;
  let pages = 0;
  for (let at = thread.length - 1; at >= 0; at -= 1) {
    const entry = thread[at]!;
    if (entry.role !== 'tool' || entry.failed) continue;
    if (WRITES.has(entry.toolName ?? '')) break;
    if (opens.has(entry.toolName ?? '')) pages += 1;
  }
  // The page being answered is not in the thread yet.
  pages += 1;
  if (pages < PAGES_BEFORE_WRITING) return null;
  return `You have opened ${pages} pages since you last wrote a file. Write what you need from them to your files now, before you open more: older pages drop out of your view.`;
}

/**
 * Applies a drift report's updates to a DSL source. Pure text work, so the browser and the tests share it. Each edit
 * goes through rewriteDeclProp, which changes one property and leaves the rest of the text alone, so one call to the
 * editor's setDsl is one undo step.
 */
import { compile } from '@/lib/dsl/compiler';
import { rewriteDeclProp } from '@/lib/dsl/rewrite';
import type { DriftUpdate } from './checkDrift';

export const REMOVED_NOTE = '(source removed from the code)';

export function applyDriftUpdates(dsl: string, updates: DriftUpdate[]): string {
  let next = dsl;
  for (const update of updates) {
    if (update.kind === 'set-source') {
      next = rewriteDeclProp(next, update.nodeName, 'source', update.source);
      continue;
    }
    // A removed source is taken out, and the note says so; an existing note is kept in front of the marker.
    const node = compile(next).nodes.find((n) => n.name === update.nodeName);
    const note = node?.note?.trim() ?? '';
    next = rewriteDeclProp(next, update.nodeName, 'source', '');
    if (!note.includes(REMOVED_NOTE)) {
      next = rewriteDeclProp(next, update.nodeName, 'note', note ? `${note} ${REMOVED_NOTE}` : REMOVED_NOTE);
    }
  }
  return next;
}

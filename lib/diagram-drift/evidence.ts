import { compile } from '@/lib/dsl/compiler';
import type { DriftReport } from './checkDrift';

/** What the drift check says about one box: its source is fine, moved, gone, or there is none. */
export type EvidenceState = 'linked' | 'moved' | 'removed' | 'no-source';

export interface NodeEvidence {
  state: EvidenceState;
  /** The words shown in the tooltip; the icon alone is never the only sign. */
  text: string;
}

const TEXT: Record<EvidenceState, string> = {
  linked: 'Linked to its source',
  moved: 'Moved: the code moved or its line changed',
  removed: 'Removed: the source is gone or cannot be read',
  'no-source': 'No source: not tied to a file',
};

/**
 * One state per box, by node name (names are unique in a diagram). A box whose source the check could not find or read
 * counts as removed; a line that moved counts as moved, as the drift panel reports it.
 */
export function nodeEvidence(dsl: string, report: DriftReport): Record<string, NodeEvidence> {
  const state = new Map<string, EvidenceState>();
  for (const node of compile(dsl).nodes) {
    state.set(node.name, node.source ? 'linked' : 'no-source');
  }
  for (const item of report.lines) state.set(item.nodeName, 'moved');
  for (const item of report.moved) state.set(item.nodeName, 'moved');
  for (const item of report.missing) state.set(item.nodeName, 'removed');
  for (const item of report.invalid) state.set(item.nodeName, 'removed');

  const result: Record<string, NodeEvidence> = {};
  for (const [name, value] of state) result[name] = { state: value, text: TEXT[value] };
  return result;
}

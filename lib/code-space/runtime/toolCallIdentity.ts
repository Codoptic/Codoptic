import { createHash } from 'node:crypto';
import { canonicalJson } from './pendingToolApproval';

/**
 * What a tool call IS, not just its id (audit M3, M4). A provider can reuse an id, so a call is matched by its name
 * and its exact input as well. Two calls in one turn that share an id are both refused, not run.
 */
export function callIdentity(call: { id: string; name: string; input: unknown }): string {
  const digest = createHash('sha256').update(canonicalJson(call.input ?? {})).digest('hex');
  return `${call.name}\u0001${digest}`;
}

/** The ids that appear more than once in one turn. */
export function duplicateToolCallIds<T extends { id: string }>(calls: readonly T[]): Set<string> {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const call of calls) {
    if (seen.has(call.id)) duplicates.add(call.id);
    seen.add(call.id);
  }
  return duplicates;
}

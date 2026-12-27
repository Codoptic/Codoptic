import { createHash } from 'node:crypto';

/** Hashes of what one model request carried, so a later turn can say which part changed. */
export interface PromptSnapshot {
  system: string;
  tools: string;
  messages: string[];
  /** The provider's cache figure for this request's reply; set once the reply is in. */
  cachedTokens?: number;
}

export interface CacheBreak {
  /** What differs from the previous request. Empty when nothing earlier changed: the provider dropped the cache anyway. */
  changed: Array<'system prompt' | 'tools' | 'earlier messages'>;
}

function digest(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/** Hashes stand in for the content so the record stays small; equal hashes mean an identical request part. */
export function promptSnapshot(messages: readonly { role: string }[], tools: unknown): PromptSnapshot {
  const [first, ...rest] = messages;
  const hasSystem = first?.role === 'system';
  return {
    system: digest(hasSystem ? JSON.stringify(first) : ''),
    tools: digest(JSON.stringify(tools)),
    messages: (hasSystem ? rest : [...messages]).map((message) => digest(JSON.stringify(message))),
  };
}

/**
 * A cache break is a reply whose cached input fell below half of the previous reply's. Providers that report no cache
 * figure are never judged. A cache also expires with time, so an unchanged prompt can still report a break.
 */
export function cacheBreakOf(previous: PromptSnapshot | undefined, current: PromptSnapshot & { cachedTokens?: number }): CacheBreak | undefined {
  if (!previous?.cachedTokens || previous.cachedTokens <= 0) return undefined;
  if ((current.cachedTokens ?? 0) >= previous.cachedTokens / 2) return undefined;
  const changed: CacheBreak['changed'] = [];
  if (previous.system !== current.system) changed.push('system prompt');
  if (previous.tools !== current.tools) changed.push('tools');
  // Earlier messages must still be the same prefix; a compaction that rewrote one is a change too.
  if (!previous.messages.every((hash, index) => current.messages[index] === hash)) changed.push('earlier messages');
  return { changed };
}

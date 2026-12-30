import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { applyLayeredCompact } from '../compactionEngine';

// The seed is the person's request followed by attached evidence (file blocks, the repository index). At compaction the
// request must survive whole; only the evidence may be clipped.

function thread(seed: string): ChatMessage[] {
  const out: ChatMessage[] = [{ role: 'system', content: 'System contract.' }, { role: 'user', content: seed }];
  for (let i = 0; i < 9; i += 1) out.push({ role: 'assistant', content: `step ${i}` }, { role: 'user', content: `follow-up ${i}` });
  return out;
}

/** A request of `length` characters with a constraint in its middle. */
function requestWithMiddleConstraint(length: number): string {
  const half = Math.floor(length / 2);
  return `${'a'.repeat(half - 40)}\nMUST-KEEP: never change the public API signature.\n${'b'.repeat(length - half - 60)}`;
}

describe('compaction keeps the request whole and clips only the evidence', () => {
  it('keeps a 12,000-character request whole, middle constraint included', () => {
    const request = requestWithMiddleConstraint(12_000);
    const compacted = applyLayeredCompact(thread(request), 'Compacted working state.');
    const seed = compacted.messages.find((message) => message.role === 'user' && message.content.includes('aaaa'))?.content ?? '';
    expect(seed).toContain('MUST-KEEP: never change the public API signature.');
    expect(seed).toContain(request);
  });

  it('clips attached evidence, not the request, when the seed is long', () => {
    const request = 'Task: rename the helper in src/util.ts and keep its callers working.';
    const evidence = `\n\n--- FILE src/big.ts (full content) ---\n${'x'.repeat(40_000)}`;
    const compacted = applyLayeredCompact(thread(request + evidence), 'Compacted working state.');
    const seed = compacted.messages.find((message) => message.content.startsWith('Task: rename'))?.content ?? '';
    expect(seed.startsWith(request)).toBe(true);
    expect(seed.length).toBeLessThan(12_000);
    expect(seed).toContain('attached evidence clipped');
  });

  it('keeps head and tail of a request over the limit and says what was left out', () => {
    const request = requestWithMiddleConstraint(40_000);
    const compacted = applyLayeredCompact(thread(request), 'Compacted working state.');
    const seed = compacted.messages.find((message) => message.role === 'user' && message.content.includes('aaaa'))?.content ?? '';
    expect(seed.startsWith('aaaa')).toBe(true);
    expect(seed.endsWith('bbbb')).toBe(true);
    expect(seed).toMatch(/characters of the request left out/);
    expect(seed).not.toContain('re-read files on demand');
  });
});

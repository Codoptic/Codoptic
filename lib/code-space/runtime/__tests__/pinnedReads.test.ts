import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import { applyLayeredCompact, PINNED_CHARS_BUDGET, wipeOldToolResults } from '../compactionEngine';
import { createDefaultToolRegistry } from '../toolRegistry';
import { CODE_MODE_TOOL_SPECS } from '../tools/specs';

const BRIEF = 'Implement the change in docs/spec.md and keep the tests green.';

/** One read of `path` whose result is `size` characters, then `after` small tool turns that push it out of the recent four. */
function threadWithRead(path: string, size: number, opts: { keep?: boolean; after?: number; brief?: string } = {}): ChatMessage[] {
  const messages: ChatMessage[] = [
    { role: 'system', content: 'Contract.' },
    { role: 'user', content: opts.brief ?? BRIEF },
    { role: 'assistant', content: '', toolCalls: [{ id: 'read-1', name: 'read_file', input: { path, ...(opts.keep ? { keep: true } : {}) } }] },
    { role: 'tool', content: '', toolResults: [{ toolCallId: 'read-1', content: `${path}\n${'x'.repeat(size)}` }] },
  ];
  for (let index = 0; index < (opts.after ?? 6); index += 1) {
    messages.push({ role: 'assistant', content: '', toolCalls: [{ id: `other-${index}`, name: 'read_file', input: { path: `other/${index}.ts` } }] });
    messages.push({ role: 'tool', content: '', toolResults: [{ toolCallId: `other-${index}`, content: `other ${index}\n${'y'.repeat(400)}` }] });
  }
  return messages;
}

const specResult = (messages: ChatMessage[]) => messages.find((m) => m.toolResults?.some((r) => r.toolCallId === 'read-1'))?.toolResults?.[0]?.content;

describe('pinned reads in the wipe layer', () => {
  it('keeps a document the request names whole after older results are wiped', () => {
    const wiped = wipeOldToolResults(threadWithRead('docs/spec.md', 5_000));
    expect(specResult(wiped)).toContain('x'.repeat(5_000));
    expect(wiped.some((m) => m.toolResults?.some((r) => r.content.includes('other/0.ts') && r.content.includes('wiped')))).toBe(true);
  });

  it('keeps a read the agent marked with keep, even when the request does not name it', () => {
    const wiped = wipeOldToolResults(threadWithRead('notes/api.md', 5_000, { keep: true, brief: 'Fix the bug.' }));
    expect(specResult(wiped)).toContain('x'.repeat(5_000));
  });

  it('wipes an unmarked read the request does not name, as before', () => {
    const wiped = wipeOldToolResults(threadWithRead('notes/api.md', 5_000, { brief: 'Fix the bug.' }));
    expect(specResult(wiped)).toContain('wiped');
  });

  it('keeps no more than the model has room for, before and after a summary', () => {
    const thread = threadWithRead('docs/spec.md', 5_000);
    expect(specResult(wipeOldToolResults(thread, 4, undefined, 4_000))).toContain('wiped');
    const summary = applyLayeredCompact(thread, 'Compacted working state.', undefined, { pinnedChars: 4_000 }).messages.find((m) => m.content.includes('Compacted working state.'));
    expect(summary?.content).not.toContain('Pinned documents');
  });

  it('does not keep a document changed after it was read, or one whose name is only part of the one the request names', () => {
    const thread = threadWithRead('docs/spec.md', 5_000);
    thread.splice(4, 0, { role: 'assistant', content: '', toolCalls: [{ id: 'edit-1', name: 'edit_file', input: { edits: [{ path: 'docs/spec.md', search: 'x', replace: 'z' }] } }] }, { role: 'tool', content: '', toolResults: [{ toolCallId: 'edit-1', content: 'Edited.' }] });
    expect(specResult(wipeOldToolResults(thread))).toContain('wiped');
    const summary = applyLayeredCompact(thread, 'Compacted working state.').messages.find((m) => m.content.includes('Compacted working state.'));
    expect(summary?.content).not.toContain('Pinned documents');
    expect(specResult(wipeOldToolResults(threadWithRead('ec.md', 5_000)))).toContain('wiped');
  });

  it('does not pin a document larger than the budget, so it is wiped as before', () => {
    const wiped = wipeOldToolResults(threadWithRead('docs/spec.md', PINNED_CHARS_BUDGET + 1_000));
    expect(specResult(wiped)).toContain('wiped');
  });

  it('keeps a git_show of a document the request names, the same way as a read', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: 'Contract.' },
      { role: 'user', content: BRIEF },
      { role: 'assistant', content: '', toolCalls: [{ id: 'read-1', name: 'git_show', input: { path: 'docs/spec.md' } }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'read-1', content: `docs/spec.md\n${'x'.repeat(5_000)}` }] },
    ];
    for (let index = 0; index < 6; index += 1) {
      messages.push({ role: 'assistant', content: '', toolCalls: [{ id: `other-${index}`, name: 'read_file', input: { path: `other/${index}.ts` } }] });
      messages.push({ role: 'tool', content: '', toolResults: [{ toolCallId: `other-${index}`, content: `other ${index}\n${'y'.repeat(400)}` }] });
    }
    expect(specResult(wipeOldToolResults(messages))).toContain('x'.repeat(5_000));
  });
});

describe('pinned reads in the summary layer', () => {
  it('carries a named document into the summary, so it is readable without a second read', () => {
    const messages = threadWithRead('docs/spec.md', 5_000, { after: 8 });
    const compacted = applyLayeredCompact(messages, 'Compacted working state.');
    expect(compacted.layer).toBe('summary');
    const summary = compacted.messages.find((m) => m.harness === 'note' && m.content.includes('Compacted working state.'));
    expect(summary?.content).toContain('Pinned documents');
    expect(summary?.content).toContain('docs/spec.md');
    expect(summary?.content).toContain('x'.repeat(5_000));
  });

  it('keeps the carried document across a second compaction', () => {
    const first = applyLayeredCompact(threadWithRead('docs/spec.md', 5_000, { after: 8 }), 'First summary.').messages;
    const grown = [...first];
    for (let index = 0; index < 10; index += 1) {
      grown.push({ role: 'assistant', content: '', toolCalls: [{ id: `later-${index}`, name: 'read_file', input: { path: `later/${index}.ts` } }] });
      grown.push({ role: 'tool', content: '', toolResults: [{ toolCallId: `later-${index}`, content: `later ${index}` }] });
    }
    const second = applyLayeredCompact(grown, 'Second summary.');
    const summary = second.messages.find((m) => m.harness === 'note' && m.content.includes('Second summary.'));
    expect(summary?.content).toContain('x'.repeat(5_000));
  });
});

describe('the keep flag on read_file', () => {
  it('is offered to the model and accepted by the registry, so the call is not refused', () => {
    const offered = CODE_MODE_TOOL_SPECS.find((spec) => spec.name === 'read_file')!;
    expect(Object.keys(offered.inputSchema.properties ?? {})).toContain('keep');
    const registered = createDefaultToolRegistry().get('read_file')!;
    expect(Object.keys(registered.inputSchema.properties ?? {})).toContain('keep');
  });
});

import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import {
  applyLayeredCompact,
  compactThresholdTokens,
  constitutionPrefix,
  estimateThreadTokens,
  fitThreadToBudget,
  hardContextLimitTokens,
  keepUserMessages,
  repairToolPairing,
} from '../compactionEngine';

// Findings of a compaction and memory audit (D1-D8).
describe('compaction keeps requests inside the window', () => {
  it('clips one huge message in a short thread to the budget, keeping its head and tail', () => {
    const huge = `START${'x'.repeat(900_000)}END`;
    const messages: ChatMessage[] = [
      { role: 'system', content: 'system prompt' },
      { role: 'user', content: huge },
      { role: 'assistant', content: 'ok' },
    ];
    expect(fitThreadToBudget(messages, 50_000)).toBe(true);
    expect(estimateThreadTokens(messages)).toBeLessThanOrEqual(50_000);
    expect(messages[0]!.content).toBe('system prompt');
    expect(messages[1]!.content.startsWith('START')).toBe(true);
    expect(messages[1]!.content.endsWith('END')).toBe(true);
    expect(messages[1]!.content).toContain('cut to fit the context window');
  });

  it('shrinks the current turn of large tool results too', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: 's' },
      { role: 'user', content: 'task' },
      { role: 'assistant', content: '', toolCalls: Array.from({ length: 24 }, (_, i) => ({ id: `c${i}`, name: 'read_file', input: {} })) },
      { role: 'tool', content: '', toolResults: Array.from({ length: 24 }, (_, i) => ({ toolCallId: `c${i}`, content: 'y'.repeat(96_000) })) },
    ];
    fitThreadToBudget(messages, 200_000);
    expect(estimateThreadTokens(messages)).toBeLessThanOrEqual(200_000);
    expect(messages[3]!.toolResults).toHaveLength(24);
  });

  it('keeps the threshold and hard limit inside small windows', () => {
    expect(compactThresholdTokens({}, 'gpt-4')).toBeLessThan(8_192);
    expect(hardContextLimitTokens('claude-sonnet-4-5', {})).toBeLessThan(200_000);
  });
});

describe('what survives a compaction', () => {
  it('keeps every user request within the budget and says when some were left out', () => {
    const few = Array.from({ length: 12 }, (_, i) => `REQ-${i}`);
    expect(keepUserMessages(few)).toEqual(few);
    const many = Array.from({ length: 40 }, (_, i) => `REQ-${i} ${'z'.repeat(390)}`);
    const kept = keepUserMessages(many);
    expect(kept[0]).toContain('REQ-0');
    expect(kept[1]).toContain('REQ-1');
    expect(kept.some((line) => /earlier message\(s\) omitted/.test(line))).toBe(true);
    expect(kept.at(-1)).toContain('REQ-39');
  });

  it('drops the duplicated project rules from the seed so the brief keeps memory and the done list', () => {
    const constitution = 'RULE '.repeat(3_000);
    const seed = `${constitutionPrefix(constitution)}Task: fix it\nMEMORY-MARK\nDefinition of Done: tests pass`;
    const messages: ChatMessage[] = [
      { role: 'system', content: 's' },
      { role: 'user', content: seed },
      ...Array.from({ length: 10 }, (_, i): ChatMessage => ({ role: i % 2 ? 'user' : 'assistant', content: `m${i}` })),
    ];
    const result = applyLayeredCompact(messages, 'summary', undefined, { seedPrefix: constitutionPrefix(constitution) });
    const brief = result.messages[1]!.content;
    expect(brief).toContain('MEMORY-MARK');
    expect(brief).toContain('Definition of Done');
    expect(brief).not.toContain('RULE RULE');
  });
});

describe('repairToolPairing', () => {
  it('answers an unanswered call and drops an orphaned result', () => {
    const repaired = repairToolPairing([
      { role: 'system', content: 's' },
      { role: 'user', content: 'u' },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'ghost', content: 'orphan' }] },
      { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'read_file', input: {} }, { id: 'b', name: 'read_file', input: {} }] },
      { role: 'tool', content: '', toolResults: [{ toolCallId: 'a', content: 'ok' }] },
      { role: 'user', content: 'next' },
    ]);
    expect(repaired.some((m) => m.toolResults?.some((r) => r.toolCallId === 'ghost'))).toBe(false);
    const resultIds = repaired.flatMap((m) => m.toolResults?.map((r) => r.toolCallId) ?? []);
    expect(resultIds).toEqual(['a', 'b']);
    expect(repaired.at(-1)).toEqual({ role: 'user', content: 'next' });
  });
});

describe('review fixes', () => {
  it('keeps the latest user message even when the first two fill the budget', () => {
    const kept = keepUserMessages(['a'.repeat(3000), 'b'.repeat(3000), 'mid'.repeat(1000), 'LATEST']);
    expect(kept.at(-1)).toBe('LATEST');
  });

  it('clips the system prompt only when nothing else can fit the window', () => {
    const messages: ChatMessage[] = [
      { role: 'system', content: 's'.repeat(100_000) },
      { role: 'user', content: 'u'.repeat(200_000) },
    ];
    fitThreadToBudget(messages, 10_000);
    expect(estimateThreadTokens(messages)).toBeLessThanOrEqual(10_000);
  });
});

describe('pictures count toward the thread estimate (QA2)', () => {
  it('charges each picture a tool returned, whatever the size of its bytes', async () => {
    const { estimateThreadTokens, IMAGE_TOKENS_ESTIMATE } = await import('../compactionEngine');
    const plain = [{ role: 'tool' as const, content: '', toolResults: [{ toolCallId: 'a', content: 'screenshot taken' }] }];
    const withImages = [{ role: 'tool' as const, content: '', toolResults: [{ toolCallId: 'a', content: 'screenshot taken', images: [{ mediaType: 'image/png', data: 'AAAA' }, { mediaType: 'image/png', data: 'BBBB' }] }] }];
    expect(estimateThreadTokens(withImages) - estimateThreadTokens(plain)).toBe(2 * IMAGE_TOKENS_ESTIMATE);
  });
});

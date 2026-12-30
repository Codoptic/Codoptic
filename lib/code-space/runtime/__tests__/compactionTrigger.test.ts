import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@/lib/agent/providers';
import {
  compactThresholdTokens,
  estimateThreadTokens,
  hardContextLimitTokens,
  measuredThreadTokens,
  TOOL_OUTPUT_TRIM_TOKENS,
  toolOutputTrimThresholdTokens,
  wipeOldToolResults,
} from '../compactionEngine';

// Long-horizon audit, group D (H3, H4): compaction must fire before the hard clip, and the size it measures must not
// fall below what the provider reported for the last request (chars/4 undercounts code and JSON).

describe('compaction fires before the hard clip (audit H3)', () => {
  it('keeps the trigger below the clip for an unknown 32k model', () => {
    const env = {} as Record<string, string | undefined>;
    const trigger = compactThresholdTokens(env, 'some-unknown-model');
    const clip = hardContextLimitTokens('some-unknown-model', env);
    expect(trigger).toBeLessThan(clip);
  });

  it('lets a 200k-window model use most of its window before compacting', () => {
    const env = {} as Record<string, string | undefined>;
    expect(compactThresholdTokens(env, 'claude-sonnet-5-5')).toBe(Math.floor((Math.floor(200_000 * 0.9) - 12_000) * 0.9));
  });
});

describe('the measured size uses the provider count when it is larger (audit H4)', () => {
  it('returns the reported prompt size when the estimate is smaller', () => {
    expect(measuredThreadTokens([{ role: 'user', content: 'short' }], 9_000)).toBe(9_000);
  });

  it('returns the estimate when no count was reported', () => {
    expect(measuredThreadTokens([{ role: 'user', content: 'x'.repeat(400) }])).toBe(100);
  });
});

// A 1M-token window puts the compaction level near 800k, while a long run's prompt stayed at 350k-395k and was never
// shortened (no trim event in the trace). Old tool output is shortened at a fixed level below that.
describe('old tool output is shortened once the prompt is large, whatever the window', () => {
  it('trims at the fixed level when the compaction level is far above it', () => {
    const env = {} as Record<string, string | undefined>;
    const compact = compactThresholdTokens(env, 'nvidia/nvidia/nemotron-3.5-super-vl-120b-a12b');
    expect(compact).toBeGreaterThan(TOOL_OUTPUT_TRIM_TOKENS);
    expect(toolOutputTrimThresholdTokens(compact)).toBe(TOOL_OUTPUT_TRIM_TOKENS);
  });

  it('never trims above the compaction level of a small window', () => {
    expect(toolOutputTrimThresholdTokens(50_000)).toBe(50_000);
  });

  it('wipes stale results and keeps every call paired with its result', () => {
    const big = (label: string) => `${label}\n${'x'.repeat(40_000)}`;
    const messages: ChatMessage[] = [{ role: 'user', content: 'Task' }];
    for (let i = 0; i < 12; i++) {
      messages.push({ role: 'assistant', content: '', toolCalls: [{ id: `r${i}`, name: 'read_file', input: { path: `f${i}.ts` } }] });
      messages.push({ role: 'tool', content: '', toolResults: [{ toolCallId: `r${i}`, content: big(`f${i}.ts`) }] });
    }
    const before = estimateThreadTokens(messages);
    const target = Math.floor(TOOL_OUTPUT_TRIM_TOKENS * 0.6);
    const wiped = wipeOldToolResults(messages, 4, target);
    expect(estimateThreadTokens(wiped)).toBeLessThan(before);
    expect(estimateThreadTokens(wiped)).toBeLessThanOrEqual(target + 4_000);
    const calls = wiped.flatMap((m) => m.toolCalls ?? []).map((c) => c.id);
    const results = wiped.flatMap((m) => m.toolResults ?? []).map((r) => r.toolCallId);
    expect(results).toEqual(calls);
    // The newest four results are kept whole.
    expect(wiped.flatMap((m) => m.toolResults ?? []).slice(-4).every((r) => r.content.startsWith('f'))).toBe(true);
  });
});

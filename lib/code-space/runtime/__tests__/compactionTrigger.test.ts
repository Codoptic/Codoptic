import { describe, expect, it } from 'vitest';
import { compactThresholdTokens, hardContextLimitTokens, measuredThreadTokens } from '../compactionEngine';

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

import { describe, expect, it } from 'vitest';
import { normalizeRuntimeScaleProfile, runtimeScaleLimits } from '../scaleProfile';

describe('runtime scale profiles', () => {
  it('defaults Code mode to deep and non-Code modes to standard', () => {
    expect(normalizeRuntimeScaleProfile(undefined, 'code')).toBe('deep');
    expect(normalizeRuntimeScaleProfile(undefined, 'plan')).toBe('standard');
  });

  it('sets no limit on helpers, tool calls, repairs, time or spend', () => {
    for (const profile of ['standard', 'deep', 'massive', 'full_access_local'] as const) expect(Object.keys(runtimeScaleLimits(profile, 'code')).sort()).toEqual(['profile', 'repeatedFailureLimit']);
  });
});

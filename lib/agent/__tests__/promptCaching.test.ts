import { describe, expect, it } from 'vitest';
import { promptCachingEnabled } from '../providers/anthropic';

// Long-horizon audit, group D (H6): a gateway or custom Anthropic endpoint gets no cache_control by default, because a
// compatible endpoint may reject the field. The switch CODE_SPACE_PROMPT_CACHING lets an operator choose either way.

describe('prompt caching on Anthropic endpoints (audit H6)', () => {
  it('caches on the Anthropic API and on the default endpoint', () => {
    expect(promptCachingEnabled(undefined, {})).toBe(true);
    expect(promptCachingEnabled('https://api.anthropic.com', {})).toBe(true);
  });

  it('does not cache on a custom endpoint by default', () => {
    expect(promptCachingEnabled('https://gateway.example.com/anthropic', {})).toBe(false);
  });

  it('turns caching on for a custom endpoint when the operator says so', () => {
    expect(promptCachingEnabled('https://gateway.example.com/anthropic', { CODE_SPACE_PROMPT_CACHING: 'on' })).toBe(true);
  });

  it('turns caching off on the Anthropic API when the operator says so', () => {
    expect(promptCachingEnabled('https://api.anthropic.com', { CODE_SPACE_PROMPT_CACHING: 'off' })).toBe(false);
  });
});

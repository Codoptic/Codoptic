import { describe, expect, it } from 'vitest';
import { describeProviderFailure } from '../providerFailureText';

// QA pass 3: the gateway's 400 for a model it does not serve said only "upstream_request_rejected".
describe('describeProviderFailure', () => {
  it('names the model and the next step when the gateway refuses it, and keeps the provider words', () => {
    const text = describeProviderFailure('freerouter stream error: bad request (upstream_request_rejected)', 'nvidia/old-model');
    expect(text).toContain('The model "nvidia/old-model" is not available');
    expect(text).toContain('Pick another model in the model menu');
    expect(text).toContain('upstream_request_rejected');
  });

  it('handles an unknown model without a name', () => {
    expect(describeProviderFailure('404 model not found', undefined)).toMatch(/^The selected model is not available/);
    expect(describeProviderFailure('404 model not found', '  ')).toMatch(/^The selected model is not available/);
  });

  it('leaves every other failure as it was', () => {
    expect(describeProviderFailure('fetch failed', 'm')).toBe('fetch failed');
    expect(describeProviderFailure('429 rate limited', 'm')).toBe('429 rate limited');
  });

  it('cuts a very long provider message', () => {
    const text = describeProviderFailure(`upstream_request_rejected ${'x'.repeat(2000)}`, 'm');
    expect(text.length).toBeLessThan(500);
  });
});

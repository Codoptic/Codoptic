// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { AnthropicProvider, isCacheControlRejection, promptCachingEnabled } from '../providers/anthropic';

// Long-horizon audit, group D (H6): a gateway or custom Anthropic endpoint gets no cache_control by default, because a
// compatible endpoint may reject the field. The switch CODE_SPACE_PROMPT_CACHING lets an operator choose either way.

describe('prompt caching on Anthropic endpoints (audit H6)', () => {
  it('caches on the Anthropic API and on the default endpoint', () => {
    expect(promptCachingEnabled(undefined, {})).toBe(true);
    expect(promptCachingEnabled('https://api.anthropic.com', {})).toBe(true);
  });

  it('caches on a custom endpoint by default too; a request the endpoint rejects falls back (decided with the user)', () => {
    expect(promptCachingEnabled('https://gateway.example.com/anthropic', {})).toBe(true);
  });

  it('turns caching on for a custom endpoint when the operator says so', () => {
    expect(promptCachingEnabled('https://gateway.example.com/anthropic', { CODE_SPACE_PROMPT_CACHING: 'on' })).toBe(true);
  });

  it('turns caching off on the Anthropic API when the operator says so', () => {
    expect(promptCachingEnabled('https://api.anthropic.com', { CODE_SPACE_PROMPT_CACHING: 'off' })).toBe(false);
  });
});

describe('falling back when an endpoint rejects cache_control', () => {
  const rejection = Object.assign(new Error('400 {"error":{"message":"Extra inputs are not permitted: system.0.cache_control"}}'), { status: 400 });

  function provider(create: (body: Record<string, unknown>) => Promise<unknown>) {
    const p = new AnthropicProvider({ apiKey: 'k', endpoint: 'https://gateway.example.com/anthropic' });
    (p as unknown as { client: unknown }).client = { messages: { create } };
    return p;
  }
  const params = { model: 'm', messages: [{ role: 'system' as const, content: 'rules' }, { role: 'user' as const, content: 'hi' }], tools: [] };
  const ok = { content: [{ type: 'text', text: 'hello' }], stop_reason: 'end_turn', usage: { input_tokens: 5, output_tokens: 1 } };

  it('recognises a rejection of the field and nothing else', () => {
    expect(isCacheControlRejection(rejection)).toBe(true);
    expect(isCacheControlRejection(Object.assign(new Error('rate limited'), { status: 429 }))).toBe(false);
    expect(isCacheControlRejection(Object.assign(new Error('bad cache_control'), { status: 500 }))).toBe(false);
    expect(isCacheControlRejection('nope')).toBe(false);
  });

  it('keeps caching on for a 400 that mentions cache_control but is not a rejection of the field (QA C-2)', () => {
    const notRejections = [
      'A maximum of 4 blocks with cache_control may be provided. Found 5.',
      'too many cache_control breakpoints in the request',
      'messages.0.content.0.cache_control.ttl: input should be 5m or 1h',
      'cache_control blocks exceed the maximum allowed',
      'prompt is too long: 250000 tokens > 200000 maximum (cache_control was set)',
    ];
    for (const text of notRejections) expect(isCacheControlRejection(Object.assign(new Error(`400 ${text}`), { status: 400 })), text).toBe(false);
    const rejections = [
      'Extra inputs are not permitted: system.0.cache_control',
      'Unknown field: cache_control',
      'cache_control is not supported by this endpoint',
      'Unrecognized request argument supplied: cache_control',
      'unexpected property "cache_control" in system[0]',
      'Additional properties are not allowed (\'cache_control\' was unexpected)',
    ];
    for (const text of rejections) expect(isCacheControlRejection(Object.assign(new Error(`400 ${text}`), { status: 400 })), text).toBe(true);
  });

  it('retries once without the field, answers the call, and keeps caching off for later calls', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const create = vi.fn(async (body: Record<string, unknown>) => {
      seen.push(JSON.parse(JSON.stringify(body)));
      if (JSON.stringify(body).includes('cache_control')) throw rejection;
      return ok;
    });
    const p = provider(create);
    const first = await p.chatWithTools(params);
    expect(first.text).toBe('hello');
    expect(create).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(seen[0])).toContain('cache_control');
    expect(JSON.stringify(seen[1])).not.toContain('cache_control');
    await p.chatWithTools(params);
    expect(create).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(seen[2])).not.toContain('cache_control');
  });

  it('does not retry an unrelated failure', async () => {
    const create = vi.fn(async () => {
      throw Object.assign(new Error('overloaded'), { status: 529 });
    });
    await expect(provider(create).chatWithTools(params)).rejects.toThrow('overloaded');
    expect(create).toHaveBeenCalledTimes(1);
  });
});


import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '../types';
import { modelAcceptsImages } from '../vision';
import { buildOpenAIToolMessages } from '../openaiCompat';
import { toAnthropicMessages } from '../anthropic';
import { toGeminiContents } from '../gemini';
import { FallbackProvider } from '../fallback';
import type { Provider } from '../types';
import { vi } from 'vitest';

// A tool result can carry pictures (read_file on a screenshot). Each provider sends them in its own format, and only a
// model that takes images is given them.
const PIXEL = { mediaType: 'image/png', data: 'AAAA' };
const history = (): ChatMessage[] => [
  { role: 'user', content: 'look' },
  { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read_file', input: { path: 'a.png' } }] },
  { role: 'tool', content: '', toolResults: [{ toolCallId: 'c1', content: 'a.png is a PNG, 1 x 1.', images: [PIXEL] }] },
];

describe('modelAcceptsImages', () => {
  it('knows the families that take images', () => {
    expect(modelAcceptsImages('anthropic', 'claude-sonnet-5-5')).toBe(true);
    expect(modelAcceptsImages('gemini', 'gemini-2.5-pro')).toBe(true);
    expect(modelAcceptsImages('openai', 'gpt-4o')).toBe(true);
    expect(modelAcceptsImages('openai', 'gpt-5')).toBe(true);
    expect(modelAcceptsImages('foundry', 'claude-opus-5-5')).toBe(true);
    expect(modelAcceptsImages('nvidia', 'meta/llama-3.2-90b-vision-instruct')).toBe(true);
    expect(modelAcceptsImages('freerouter', 'fr-vision')).toBe(true);
  });
  it('does not guess for text models, gateway aliases or an unknown model', () => {
    expect(modelAcceptsImages('freerouter', 'fr-fast')).toBe(false);
    // A text alias sends pictures to fr-vision (freeRouterModelLadder).
    expect(modelAcceptsImages('freerouter', 'fr-code')).toBe(true);
    expect(modelAcceptsImages('nvidia', 'nvidia/nemotron-3-ultra-550b-a55b')).toBe(false);
    expect(modelAcceptsImages('deepseek', 'deepseek-chat')).toBe(false);
    expect(modelAcceptsImages('openai', 'o1-mini')).toBe(false);
    expect(modelAcceptsImages('local', 'qwen2.5-coder')).toBe(false);
    expect(modelAcceptsImages('openai', '')).toBe(false);
  });
  it('can be forced on or off for a deployment', () => {
    expect(modelAcceptsImages('local', 'my-model', { CODE_SPACE_IMAGE_INPUT: 'on' })).toBe(true);
    expect(modelAcceptsImages('anthropic', 'claude-sonnet-5-5', { CODE_SPACE_IMAGE_INPUT: 'off' })).toBe(false);
  });
});

describe('tool-result pictures on the wire', () => {
  it('anthropic: the tool_result holds a text block and an image block', () => {
    const out = toAnthropicMessages(history());
    const block = (out[2]!.content as Array<{ type: string; content: unknown }>)[0]!;
    expect(block.type).toBe('tool_result');
    expect(block.content).toEqual([
      { type: 'text', text: 'a.png is a PNG, 1 x 1.' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
    ]);
  });

  it('anthropic: a result with no pictures keeps its plain string', () => {
    const plain = history();
    plain[2]!.toolResults![0]!.images = undefined;
    const block = (toAnthropicMessages(plain)[2]!.content as Array<{ content: unknown }>)[0]!;
    expect(block.content).toBe('a.png is a PNG, 1 x 1.');
  });

  it('openai-compatible: the tool message stays text, and a user message right after carries the picture', () => {
    const out = buildOpenAIToolMessages(history());
    expect(out[2]).toMatchObject({ role: 'tool', tool_call_id: 'c1', content: 'a.png is a PNG, 1 x 1.' });
    expect(out[3]).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'The tool result above returned this image (a.png is a PNG, 1 x 1.):' },
        { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      ],
    });
    expect(out).toHaveLength(4);
  });

  it('openai-compatible: every tool message comes before the picture messages (the API wants the answers together)', () => {
    const two = history();
    two[1]!.toolCalls!.push({ id: 'c2', name: 'read_file', input: { path: 'b.png' } });
    two[2]!.toolResults!.push({ toolCallId: 'c2', content: 'b.png', images: [PIXEL] });
    const roles = buildOpenAIToolMessages(two).map((m) => m.role);
    expect(roles).toEqual(['user', 'assistant', 'tool', 'tool', 'user', 'user']);
  });

  it('gemini: the function response stays text and an inline-data turn follows it', () => {
    const out = toGeminiContents(history());
    expect(out[2]!.role).toBe('function');
    expect(out[3]).toEqual({
      role: 'user',
      parts: [{ text: 'The tool result above returned this image (a.png is a PNG, 1 x 1.):' }, { inlineData: { mimeType: 'image/png', data: 'AAAA' } }],
    });
  });
});

describe('a fallback to a model that cannot take images', () => {
  const stub = (id: 'freerouter' | 'nvidia', impl: Partial<Provider>): Provider => ({ id, validate: async () => ({ ok: true }), chat: async () => 'unused', ...impl });
  const down = Object.assign(new Error('503'), { status: 503 });

  it('is sent the thread without its pictures, and the text that describes them stays', async () => {
    const received = vi.fn(async (_params: { messages: ChatMessage[] }) => ({ text: 'ok', toolCalls: [], stopReason: 'end_turn' as const }));
    const chain = new FallbackProvider(
      { provider: stub('nvidia', { chatWithTools: async () => Promise.reject(down) }), mapModel: (m) => m },
      { provider: stub('freerouter', { chatWithTools: received }), mapModel: () => 'fr-fast' },
    );
    await chain.chatWithTools({ model: 'meta/llama-3.2-90b-vision-instruct', messages: history(), tools: [] });
    const sent = received.mock.calls[0]![0].messages;
    expect(sent[2]!.toolResults![0]!.images).toBeUndefined();
    expect(sent[2]!.toolResults![0]!.content).toBe('a.png is a PNG, 1 x 1.');
  });

  it('is told when a picture the person attached is missing, so it does not guess', async () => {
    const received = vi.fn(async (_params: { messages: ChatMessage[] }) => ({ text: 'ok', toolCalls: [], stopReason: 'end_turn' as const }));
    const chain = new FallbackProvider(
      { provider: stub('nvidia', { chatWithTools: async () => Promise.reject(down) }), mapModel: (m) => m },
      { provider: stub('freerouter', { chatWithTools: received }), mapModel: () => 'fr-fast' },
    );
    const original: ChatMessage[] = [{ role: 'user', content: 'Match this design', images: [PIXEL] }];
    await chain.chatWithTools({ model: 'meta/llama-3.2-90b-vision-instruct', messages: original, tools: [] });
    const [sent] = received.mock.calls[0]![0].messages;
    expect(sent!.images).toBeUndefined();
    expect(sent!.content).toMatch(/^Match this design\n\n\[A picture came with this message, but you cannot see pictures/);
    expect(original[0]!.content).toBe('Match this design');
  });

  it('keeps the pictures when the fallback model takes images', async () => {
    const received = vi.fn(async (_params: { messages: ChatMessage[] }) => ({ text: 'ok', toolCalls: [], stopReason: 'end_turn' as const }));
    const chain = new FallbackProvider(
      { provider: stub('nvidia', { chatWithTools: async () => Promise.reject(down) }), mapModel: (m) => m },
      { provider: stub('freerouter', { chatWithTools: received }), mapModel: () => 'fr-vision' },
    );
    await chain.chatWithTools({ model: 'meta/llama-3.2-90b-vision-instruct', messages: history(), tools: [] });
    expect(received.mock.calls[0]![0].messages[2]!.toolResults![0]!.images).toHaveLength(1);
  });
});

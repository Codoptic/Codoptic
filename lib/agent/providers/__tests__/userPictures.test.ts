import { describe, expect, it } from 'vitest';
import { toAnthropicMessages } from '../anthropic';
import { toGeminiContents } from '../gemini';
import { buildOpenAIToolMessages } from '../openaiCompat';
import type { ChatMessage } from '../types';

const picture = { mediaType: 'image/png', data: 'iVBORw0KGgo=' };

describe('pictures a person attached reach a vision model in each provider format', () => {
  const withPicture: ChatMessage[] = [{ role: 'user', content: 'What is wrong here?', images: [picture] }];

  it('sends Anthropic a text block and an image block', () => {
    const [message] = toAnthropicMessages(withPicture);
    expect(message?.role).toBe('user');
    expect(message?.content).toEqual([
      { type: 'text', text: 'What is wrong here?' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: picture.data } },
    ]);
  });

  it('keeps a plain text message as plain text when it has no pictures', () => {
    const [message] = toAnthropicMessages([{ role: 'user', content: 'no picture' }]);
    expect(message?.content).toBe('no picture');
  });

  it('sends OpenAI-compatible providers an image_url part as a data URL', () => {
    const [message] = buildOpenAIToolMessages(withPicture);
    expect(message?.content).toEqual([
      { type: 'text', text: 'What is wrong here?' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${picture.data}` } },
    ]);
  });

  it('sends Gemini an inline image part', () => {
    const [content] = toGeminiContents(withPicture);
    expect(content).toEqual({
      role: 'user',
      parts: [{ text: 'What is wrong here?' }, { inlineData: { mimeType: 'image/png', data: picture.data } }],
    });
  });
});

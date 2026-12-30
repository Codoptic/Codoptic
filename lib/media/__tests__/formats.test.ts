import { describe, expect, it, vi } from 'vitest';
import { chooseRoute, MODELS } from '../catalog';
import { openaiAdapter } from '../adapters/openai';
import { geminiAdapter } from '../adapters/gemini';
import type { ImageRequest, ModelInfo } from '../types';

const openaiModel = MODELS.find((m) => m.id === 'openai/gpt-image-2.6-flare') as ModelInfo;

describe('request formats follow the official pages only', () => {
  it('does not offer OpenAI for editing, since the edit route is not confirmed on the official page', () => {
    const avail = { key: (p: string) => (p === 'openai' ? 'k' : ''), localEndpoint: '' };
    const route = chooseRoute({ op: 'edit', references: [new Uint8Array(4)], count: 1, model: openaiModel.id }, avail);
    expect('error' in route).toBe(true);
  });

  it('the OpenAI adapter sends no edit request', async () => {
    const fetchMock = vi.fn(async (..._a: unknown[]) => new Response('{}', { status: 200 }));
    const req: ImageRequest = { prompt: 'x', op: 'edit', count: 1, references: [new Uint8Array(4)], format: 'png' };
    await expect(openaiAdapter.generate(openaiModel, req, { apiKey: 'k', baseUrl: '', fetch: fetchMock as unknown as typeof fetch })).rejects.toThrow('not enabled');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('the Gemini adapter sends nothing until its request format is confirmed', async () => {
    const fetchMock = vi.fn(async (..._a: unknown[]) => new Response('{}', { status: 200 }));
    const req: ImageRequest = { prompt: 'x', op: 'generate', count: 1, references: [], format: 'png' };
    await expect(geminiAdapter.generate(openaiModel, req, { apiKey: 'k', baseUrl: '', fetch: fetchMock as unknown as typeof fetch })).rejects.toThrow('not enabled');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

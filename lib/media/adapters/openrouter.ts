import type { ImageRequest, ModelInfo, ProviderAdapter, ProviderCall } from '../types';
import { BadProviderReply } from '../types';
import { decodeBase64, readJsonReply } from './http';

/**
 * OpenRouter images: POST https://openrouter.ai/api/v1/images with JSON model, prompt, n, response_format "b64_json". The
 * picture is data[].b64_json. Taken from openrouter.ai/docs/guides/overview/multimodal/image-generation (read 30 Dec 2026
 * through a secondary copy). Generation only: editing is not confirmed for this route, so the catalogue does not offer it.
 */
export const openrouterAdapter: ProviderAdapter = {
  provider: 'openrouter',
  async generate(model: ModelInfo, req: ImageRequest, call: ProviderCall): Promise<Uint8Array[]> {
    const res = await call.fetch('https://openrouter.ai/api/v1/images', {
      method: 'POST',
      headers: { authorization: `Bearer ${call.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: model.apiModel, prompt: req.prompt, n: req.count, response_format: 'b64_json', ...(req.size ? { size: req.size } : {}) }),
      signal: call.signal,
    });
    const reply = await readJsonReply<{ data?: Array<{ b64_json?: string; url?: string }> }>(res);
    const items = reply.data ?? [];
    if (!items.length) throw new BadProviderReply('The provider returned no picture.');
    return items.map((item) => decodeBase64(item.b64_json));
  },
};

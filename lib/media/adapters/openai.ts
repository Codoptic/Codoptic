import type { ImageRequest, ModelInfo, ProviderAdapter, ProviderCall } from '../types';
import { decodeBase64, readJsonReply } from './http';

/**
 * OpenAI image generation. Read 30 Dec 2026 on developers.openai.com/api/reference/resources/images (the official host that
 * platform.openai.com redirects to): POST https://api.openai.com/v1/images/generations, header "Authorization: Bearer <key>",
 * JSON body with model, prompt, n, size, output_format. The picture is in data[].b64_json; the page says GPT image models
 * always return base64 and do not accept response_format "url". Pricing is not stated on that page, so prices stay unknown.
 *
 * Editing is left out: the edit route is not confirmed on the page read.
 */
export const openaiAdapter: ProviderAdapter = {
  provider: 'openai',
  async generate(model: ModelInfo, req: ImageRequest, call: ProviderCall): Promise<Uint8Array[]> {
    if (req.op === 'edit') throw new Error('OpenAI picture editing is not enabled: its request format is not confirmed.');
    const body: Record<string, unknown> = { model: model.apiModel, prompt: req.prompt, n: req.count, output_format: req.format };
    if (req.size) body.size = req.size;
    const res = await call.fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST',
      headers: { authorization: `Bearer ${call.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: call.signal,
    });
    const reply = await readJsonReply<{ data?: Array<{ b64_json?: string }> }>(res);
    const items = reply.data ?? [];
    if (!items.length) throw new Error('The provider returned no picture.');
    return items.map((item) => decodeBase64(item.b64_json));
  },
};

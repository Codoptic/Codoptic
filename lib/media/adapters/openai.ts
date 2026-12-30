import type { ImageRequest, ModelInfo, ProviderAdapter, ProviderCall } from '../types';
import { dataUrl, decodeBase64, readJsonReply } from './http';
import { sniffImage } from '../sniff';

/**
 * OpenAI images. Generate: POST https://api.openai.com/v1/images/generations, JSON with model, prompt, n, size. Edit:
 * POST https://api.openai.com/v1/images/edits, JSON with prompt and images as [{ image_url: data URL }]. The picture comes
 * back as data[0].b64_json (GPT image models always return base64). Taken from developers.openai.com/api/reference/resources/images
 * (read 30 Dec 2026 through a secondary copy: check the official reference before enabling paid use).
 */
export const openaiAdapter: ProviderAdapter = {
  provider: 'openai',
  async generate(model: ModelInfo, req: ImageRequest, call: ProviderCall): Promise<Uint8Array[]> {
    const edit = req.op === 'edit';
    const url = `https://api.openai.com/v1/images/${edit ? 'edits' : 'generations'}`;
    const body: Record<string, unknown> = { model: model.apiModel, prompt: req.prompt, n: req.count, output_format: req.format };
    if (req.size) body.size = req.size;
    if (edit) {
      body.images = req.references.map((bytes) => ({ image_url: dataUrl(bytes, mimeOf(bytes)) }));
      if (req.mask) body.mask = { image_url: dataUrl(req.mask, mimeOf(req.mask)) };
    }
    const res = await call.fetch(url, {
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

function mimeOf(bytes: Uint8Array): string {
  const type = sniffImage(bytes);
  return type === 'png' ? 'image/png' : type === 'webp' ? 'image/webp' : 'image/jpeg';
}

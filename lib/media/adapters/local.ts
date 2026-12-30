import type { ImageRequest, ModelInfo, ProviderAdapter, ProviderCall } from '../types';
import { BadProviderReply } from '../types';
import { decodeBase64, readJsonReply } from './http';

/**
 * The local runner slot. The address is set in Settings and must be this Mac. The runner is whatever the person has
 * installed there; Codoptic installs nothing. Its contract is this app's own, OpenAI-shaped generation route (see
 * docs/ for the runner), so it is not a third-party format.
 */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

export const localAdapter: ProviderAdapter = {
  provider: 'local',
  async generate(model: ModelInfo, req: ImageRequest, call: ProviderCall): Promise<Uint8Array[]> {
    const url = new URL('/v1/images/generations', call.baseUrl);
    if (!LOOPBACK.has(url.hostname)) throw new BadProviderReply('The local runner must be on this Mac (127.0.0.1 or localhost).');
    const res = await call.fetch(url.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(call.apiKey ? { 'x-codoptic-token': call.apiKey } : {}) },
      body: JSON.stringify({ model: model.apiModel, prompt: req.prompt, n: req.count, ...(req.size ? { size: req.size } : {}) }),
      signal: call.signal,
    });
    const body = await readJsonReply<{ data?: Array<{ b64_json?: string }> }>(res);
    const items = body.data ?? [];
    if (!items.length) throw new BadProviderReply('The local runner returned no picture.');
    return items.map((item) => decodeBase64(item.b64_json));
  },
};

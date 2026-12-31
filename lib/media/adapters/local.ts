import type { ImageRequest, ModelInfo, ProviderAdapter, ProviderCall } from '../types';
import { BadProviderReply } from '../types';
import { decodeBase64, readJsonReply } from './http';

/**
 * The local runner slot. The address is set in Settings and must be this Mac. The runner is whatever the person has
 * installed there; Codoptic installs nothing. Its contract is this app's own, OpenAI-shaped generation route (see
 * docs/ for the runner), so it is not a third-party format.
 */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/** About the model's own million pixels in the shape asked for, in the steps of 16 it needs. An unknown shape stays square. */
export function sizeForAspect(aspect: string | undefined): string | undefined {
  const m = /^\s*(\d+(?:\.\d+)?)\s*[:x/]\s*(\d+(?:\.\d+)?)\s*$/i.exec(aspect ?? '');
  const ratio = m ? Number(m[1]) / Number(m[2]) : NaN;
  if (!Number.isFinite(ratio) || ratio < 0.25 || ratio > 4) return undefined;
  const step = (n: number) => Math.round(n / 16) * 16;
  return `${step(Math.sqrt(1024 * 1024 * ratio))}x${step(Math.sqrt((1024 * 1024) / ratio))}`;
}

export const localAdapter: ProviderAdapter = {
  provider: 'local',
  async generate(model: ModelInfo, req: ImageRequest, call: ProviderCall): Promise<Uint8Array[]> {
    const url = new URL('/v1/images/generations', call.baseUrl);
    if (!LOOPBACK.has(url.hostname)) throw new BadProviderReply('The local runner must be on this Mac (127.0.0.1 or localhost).');
    const size = req.size ?? sizeForAspect(req.aspect);
    const res = await call.fetch(url.toString(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(call.apiKey ? { 'x-codoptic-token': call.apiKey } : {}) },
      body: JSON.stringify({ model: model.apiModel, prompt: req.prompt, n: req.count, ...(size ? { size } : {}), ...(req.seed !== undefined ? { seed: req.seed } : {}) }),
      signal: call.signal,
    });
    if (res.status === 500) throw new BadProviderReply('The picture program on this Mac could not make the picture. Try again; if it happens again, close some large apps, because it may be short of memory.');
    const body = await readJsonReply<{ data?: Array<{ b64_json?: string }> }>(res);
    const items = body.data ?? [];
    if (!items.length) throw new BadProviderReply('The local runner returned no picture.');
    return items.map((item) => decodeBase64(item.b64_json));
  },
};

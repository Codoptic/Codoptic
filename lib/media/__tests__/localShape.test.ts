import { describe, expect, it, vi } from 'vitest';
import { localAdapter, sizeForAspect } from '../adapters/local';
import { MODELS } from '../catalog';
import type { ImageRequest } from '../types';

const model = MODELS.find((m) => m.provider === 'local')!;
const req = (over: Partial<ImageRequest>): ImageRequest => ({ prompt: 'a fox', op: 'generate', count: 1, references: [], format: 'png', ...over });
async function sent(over: Partial<ImageRequest>) {
  const fetcher = vi.fn(async (_url: unknown, _init?: RequestInit) => Response.json({ data: [{ b64_json: 'AAAA' }] }));
  await localAdapter.generate(model, req(over), { apiKey: 't', baseUrl: 'http://127.0.0.1:1', fetch: fetcher as unknown as typeof fetch });
  return JSON.parse(String(fetcher.mock.calls[0]![1]!.body)) as Record<string, unknown>;
}

describe('the shape of a picture made on this Mac', () => {
  it('turns a shape into a size the model takes', () => {
    expect(sizeForAspect('16:9')).toBe('1360x768');
    expect(sizeForAspect('9:16')).toBe('768x1360');
    expect(sizeForAspect('1:1')).toBe('1024x1024');
    expect(sizeForAspect('4:5')).toBe('912x1152');
    for (const wrong of [undefined, '', 'wide', '0:9', '40:1']) expect(sizeForAspect(wrong)).toBeUndefined();
  });
  it('sends the shape and the seed, and a size given in full wins', async () => {
    expect(await sent({ aspect: '16:9', seed: 7 })).toMatchObject({ size: '1360x768', seed: 7 });
    expect(await sent({ aspect: '16:9', size: '512x512' })).toMatchObject({ size: '512x512' });
    expect(await sent({})).not.toHaveProperty('size');
  });
  it('says what to do when the program itself failed', async () => {
    const fetcher = async () => Response.json({ error: { message: 'The picture could not be made: RuntimeError.' } }, { status: 500 });
    await expect(localAdapter.generate(model, req({}), { apiKey: 't', baseUrl: 'http://127.0.0.1:1', fetch: fetcher as unknown as typeof fetch })).rejects.toThrow('on this Mac could not make the picture');
  });
});

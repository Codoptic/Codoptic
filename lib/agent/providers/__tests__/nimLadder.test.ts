import { afterEach, describe, expect, it, vi } from 'vitest';
import { NvidiaProvider, nimModelLadder, NVIDIA_NIM_DEFAULT_MODEL } from '../nvidia';
import { resetKeyPools } from '../keyPool';

afterEach(() => {
  resetKeyPools();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('NIM model ladder', () => {
  it('defaults to Prophet\'s ranking with Ultra first', () => {
    expect(NVIDIA_NIM_DEFAULT_MODEL).toBe('nvidia/nemotron-3-ultra-550b-a55b');
    expect(nimModelLadder('nvidia/nemotron-3-ultra-550b-a55b', {}).slice(0, 3)).toEqual([
      'nvidia/nemotron-3-ultra-550b-a55b',
      'nvidia/nemotron-3-ultra-550b-a55b',
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
    ]);
    expect(nimModelLadder('x', { NVIDIA_NIM_MODEL_LADDER: 'a, b' })).toEqual(['x', 'a', 'b']);
  });

  it('moves to the next model when every key answers 404 for the requested one', async () => {
    vi.stubEnv('NVIDIA_NIM_API_KEY_1', 'nvapi-a');
    vi.stubEnv('NVIDIA_NIM_API_KEY_2', 'nvapi-b');
    const seen: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as { model: string };
        seen.push(body.model);
        if (body.model === 'nvidia/nemotron-3-ultra-550b-a55b') return json(404, { status: 404, detail: "Function 'x': Not found for account 'y'" });
        return json(200, { choices: [{ message: { content: `from ${body.model}` }, finish_reason: 'stop' }] });
      }),
    );
    const provider = new NvidiaProvider({ apiKey: '' });
    await expect(provider.chat({ model: 'nvidia/nemotron-3-ultra-550b-a55b', messages: [{ role: 'user', content: 'hi' }] })).resolves.toBe(
      'from nvidia/nemotron-3.5-super-vl-120b-a12b',
    );
    // Both keys were asked for Ultra once, then the ladder moved on.
    expect(seen.filter((m) => m.includes('ultra'))).toHaveLength(2);
  });
});

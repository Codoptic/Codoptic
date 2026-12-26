import { afterEach, describe, expect, it, vi } from 'vitest';

const phone = vi.hoisted(() => ({ is: true }));
const transcribe = vi.hoisted(() => vi.fn(async (_recording: { bytes: Uint8Array; mime: string }) => ({ text: ' run the tests ', model: 'm' })));
vi.mock('@/lib/remote/gate', () => ({ phoneCaller: () => (phone.is ? { phoneId: 'p' } : null), notThePhone: () => new Response(null, { status: 404 }) }));
vi.mock('@/lib/agent/freerouter/transcribe', async (load) => ({ ...(await load<typeof import('@/lib/agent/freerouter/transcribe')>()), transcribe }));
const { POST } = await import('../route');
const send = (body: unknown) => POST(new Request('http://x/api/phone/transcribe', { method: 'POST', body: JSON.stringify(body) }));

describe('speech from the phone', () => {
  afterEach(() => {
    phone.is = true;
    transcribe.mockClear();
  });

  it('turns an iPhone recording into words', async () => {
    const answer = await send({ type: 'audio/mp4;codecs=mp4a.40.2', data: Buffer.from('sound').toString('base64') });
    expect(await answer.json()).toEqual({ text: 'run the tests' });
    expect(Buffer.from(transcribe.mock.calls[0]![0].bytes).toString()).toBe('sound');
    expect(transcribe.mock.calls[0]![0].mime).toBe('audio/mp4');
  });

  it('refuses anything else, and anyone else', async () => {
    expect((await send({ type: 'text/html', data: 'aGk=' })).status).toBe(400);
    expect((await send({ type: 'audio/mp4', data: 'not base64!' })).status).toBe(400);
    expect((await send({ type: 'audio/mp4', data: '' })).status).toBe(400);
    phone.is = false;
    expect((await send({ type: 'audio/mp4', data: 'aGk=' })).status).toBe(404);
    expect(transcribe).not.toHaveBeenCalled();
  });
});

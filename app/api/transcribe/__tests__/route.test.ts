// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetKeyPools } from '@/lib/agent/providers/keyPool';
import { MAX_AUDIO_BYTES } from '@/lib/agent/freerouter/transcribe';
import { POST } from '../route';

const calls: Array<{ url: string; model: unknown; file: File | null }> = [];
let answers: Array<Response> = [];
beforeEach(() => {
  calls.length = 0;
  for (let index = 1; index <= 9; index += 1) vi.stubEnv(`FISH_AUDIO_API_KEY_${index}`, '');
  vi.stubEnv('FREE_ROUTER_API_KEY', 'gateway-key');
  vi.stubEnv('FISH_AUDIO_API_KEY_1', 'own-key');
  resetKeyPools();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const form = init.body as FormData;
    calls.push({ url, model: form.get('model'), file: (form.get('file') ?? form.get('audio')) as File | null });
    return answers.shift() ?? new Response('{}', { status: 500 });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetKeyPools();
});
const send = (type: string, body: BodyInit = new Uint8Array([1, 2, 3])) => POST(new Request('http://localhost/api/transcribe', { method: 'POST', headers: { 'Content-Type': type }, body }));

it('hands the recording to the gateway with a file name that matches its type', async () => {
  answers = [Response.json({ text: ' Hello there. ' })];
  const response = await send('audio/mp4;codecs=mp4a');
  expect(await response.json()).toEqual({ text: 'Hello there.', model: 'fish/transcribe-2-pro' });
  expect(calls[0]!.file).toMatchObject({ name: 'speech.m4a', type: 'audio/mp4', size: 3 });
});

it('tries the second model and then this machine’s own key', async () => {
  answers = [new Response('{}', { status: 400 }), new Response('{}', { status: 400 }), Response.json({ text: 'Own key' })];
  expect(await (await send('audio/webm')).json()).toMatchObject({ text: 'Own key' });
  expect(calls.map((call) => call.model)).toEqual(['fish/transcribe-2-pro', 'elevenlabs/scribe_v2', null]);
  expect(calls[2]!.url).toBe('https://api.fish.audio/v1/asr');
});

it('refuses what is not a recording, is empty or is too large, without calling anyone', async () => {
  expect((await send('application/json', '{}')).status).toBe(415);
  expect((await send('audio/webm', new Uint8Array())).status).toBe(400);
  expect((await send('audio/webm', new Uint8Array(MAX_AUDIO_BYTES + 1))).status).toBe(413);
  expect(calls).toEqual([]);
});

it('keeps provider details out of the error', async () => {
  answers = [400, 400, 400].map((status) => new Response('{"message":"account 42"}', { status }));
  const response = await send('audio/webm');
  expect(response.status).toBe(502);
  expect(JSON.stringify(await response.json())).not.toContain('42');
});

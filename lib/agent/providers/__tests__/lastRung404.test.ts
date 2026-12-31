import { afterEach, expect, it, vi } from 'vitest';
import { FreeRouterProvider } from '../freerouter';
import { resetKeyPools } from '../keyPool';

afterEach(() => {
  resetKeyPools();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

it('asks the last model again seconds after a passing 404, not five minutes later', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.stubEnv('FREE_ROUTER_API_KEY', 'sk-fr-test');
  let up = false;
  const seen: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    seen.push((JSON.parse(String(init.body)) as { model: string }).model);
    return up ? json(200, { model: 'm', choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }] }) : json(404, { error: { message: 'No upstream for this model' } });
  }));
  const p = new FreeRouterProvider({ apiKey: '' });
  const ask = () => p.chat({ model: 'fr-code', messages: [{ role: 'user', content: 'hi' }] });
  await expect(ask()).rejects.toThrow(/No upstream/);
  expect(seen.at(-1)).toBe('fr-code');
  up = true;
  vi.setSystemTime(Date.now() + 6_000);
  await expect(ask()).resolves.toBe('hello');
  expect(seen.at(-1)).toBe('fr-code');
});

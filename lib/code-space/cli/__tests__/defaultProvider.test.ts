// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/health/providers/route';
import { askServerDefaultProvider, chooseProvider } from '../serverProvider';

// With no --provider and none set in this shell, a run uses the running server's own default, not always freerouter.

describe('which provider a run uses when none is named', () => {
  it('the flag wins, then this shell, then the server, then freerouter', () => {
    expect(chooseProvider('nvidia', 'foundry', 'local')).toBe('nvidia');
    expect(chooseProvider(undefined, 'foundry', 'local')).toBe('foundry');
    expect(chooseProvider(undefined, undefined, 'local')).toBe('local');
    expect(chooseProvider(undefined, '', null)).toBe('freerouter');
  });

  it('reads the server default from the read-only providers route, and accepts only a plain provider name', async () => {
    const answer = (body: unknown, status = 200) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    expect(await askServerDefaultProvider('http://127.0.0.1:3000', {}, answer({ providers: [], defaultProvider: 'nvidia' }))).toBe('nvidia');
    expect(await askServerDefaultProvider('http://127.0.0.1:3000', {}, answer({ providers: [] }))).toBeNull();
    expect(await askServerDefaultProvider('http://127.0.0.1:3000', {}, answer({ defaultProvider: '../../x' }))).toBeNull();
    expect(await askServerDefaultProvider('http://127.0.0.1:3000', {}, answer({ defaultProvider: 'nvidia' }, 401))).toBeNull();
    expect(await askServerDefaultProvider('http://127.0.0.1:3000', {}, (async () => { throw new TypeError('fetch failed'); }) as unknown as typeof fetch)).toBeNull();
  });

  it('the route names the default the server itself uses', async () => {
    const saved = process.env.CODOPTIC_DEFAULT_PROVIDER;
    try {
      process.env.CODOPTIC_DEFAULT_PROVIDER = 'nvidia';
      const json = (await (await GET()).json()) as { defaultProvider?: string; providers: unknown[] };
      expect(json.defaultProvider).toBe('nvidia');
      expect(Array.isArray(json.providers)).toBe(true);
    } finally {
      if (saved === undefined) delete process.env.CODOPTIC_DEFAULT_PROVIDER;
      else process.env.CODOPTIC_DEFAULT_PROVIDER = saved;
    }
  });
});

describe('the default provider setting', () => {
  let saved: string | undefined;
  beforeEach(() => {
    saved = process.env.CODOPTIC_DEFAULT_PROVIDER;
  });
  afterEach(() => {
    if (saved === undefined) delete process.env.CODOPTIC_DEFAULT_PROVIDER;
    else process.env.CODOPTIC_DEFAULT_PROVIDER = saved;
  });
  it('is freerouter when the server does not name one', async () => {
    delete process.env.CODOPTIC_DEFAULT_PROVIDER;
    const json = (await (await GET()).json()) as { defaultProvider?: string };
    expect(json.defaultProvider).toBe('freerouter');
  });
});

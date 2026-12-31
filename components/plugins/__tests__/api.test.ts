import { describe, expect, it, vi } from 'vitest';
import { loadPlugins, sendPlugins } from '../api';
import type { PluginsView } from '@/lib/plugins/types';

const view: PluginsView = { connected: [], catalogue: [] };

describe('loadPlugins', () => {
  it('reads the view from GET /api/plugins', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(view), { status: 200 }));
    await expect(loadPlugins(fetcher as unknown as typeof fetch)).resolves.toEqual(view);
    expect(fetcher).toHaveBeenCalledWith('/api/plugins', expect.objectContaining({ method: 'GET' }));
  });

  it('says it is offline when the network is down', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(loadPlugins(fetcher as unknown as typeof fetch)).rejects.toMatchObject({ kind: 'offline' });
  });

  it('says it failed when the server answers with an error', async () => {
    const fetcher = vi.fn(async () => new Response('boom', { status: 500 }));
    await expect(loadPlugins(fetcher as unknown as typeof fetch)).rejects.toMatchObject({ kind: 'failed' });
  });
});

describe('sendPlugins', () => {
  it('posts the action as JSON and returns the answer', async () => {
    const answer = { ok: true, view };
    const fetcher = vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 }));
    await expect(sendPlugins({ do: 'turn', id: 'neon', on: false }, fetcher as unknown as typeof fetch)).resolves.toEqual(answer);
    const [, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ do: 'turn', id: 'neon', on: false });
  });

  it('gives a plain line and changes nothing when there is no network', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(sendPlugins({ do: 'check', id: 'neon' }, fetcher as unknown as typeof fetch)).resolves.toEqual({ ok: false, says: 'No network. Nothing was changed.' });
  });

  it('gives a plain line when the answer is not usable', async () => {
    const fetcher = vi.fn(async () => new Response('<html>', { status: 502 }));
    await expect(sendPlugins({ do: 'check', id: 'neon' }, fetcher as unknown as typeof fetch)).resolves.toEqual({ ok: false, says: 'Codoptic could not do that. Try again.' });
  });
});

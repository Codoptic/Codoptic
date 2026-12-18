import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_FETCH_TIMEOUT_MS, FetchTimeoutError, fetchWithTimeout } from '../fetchWithTimeout';

afterEach(() => vi.useRealTimers());

function hangingFetch(): typeof fetch {
  return ((_input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const fail = () => {
        const error = new Error('aborted');
        error.name = 'AbortError';
        reject(error);
      };
      if (init?.signal?.aborted) fail();
      init?.signal?.addEventListener('abort', fail);
    })) as typeof fetch;
}

describe('fetchWithTimeout', () => {
  it('uses a 30 second default', () => {
    expect(DEFAULT_FETCH_TIMEOUT_MS).toBe(30_000);
  });

  it('resolves normally and passes init through', async () => {
    const impl = vi.fn(async () => new Response('ok'));
    const res = await fetchWithTimeout('/x', { method: 'POST' }, impl as unknown as typeof fetch);
    expect(await res.text()).toBe('ok');
    expect(impl).toHaveBeenCalledWith('/x', expect.objectContaining({ method: 'POST' }));
  });

  it('rejects with FetchTimeoutError after the deadline', async () => {
    vi.useFakeTimers();
    const promise = fetchWithTimeout('/slow', { timeoutMs: 1000 }, hangingFetch());
    const assertion = expect(promise).rejects.toBeInstanceOf(FetchTimeoutError);
    await vi.advanceTimersByTimeAsync(1001);
    await assertion;
  });

  it('propagates a caller abort as an AbortError, not a timeout', async () => {
    const controller = new AbortController();
    const promise = fetchWithTimeout('/x', { signal: controller.signal, timeoutMs: 5000 }, hangingFetch());
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('aborts at once when the caller signal is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(fetchWithTimeout('/x', { signal: controller.signal }, hangingFetch())).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('skips the timer when timeoutMs is 0', async () => {
    const impl = vi.fn(async () => new Response('ok'));
    await fetchWithTimeout('/x', { timeoutMs: 0 }, impl as unknown as typeof fetch);
    expect(impl).toHaveBeenCalledOnce();
  });
});

import { describe, expect, it, vi } from 'vitest';
import { fetchCommands } from '../commandRequests';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('fetchCommands', () => {
  it('posts the root path and returns the commands and trust flag', async () => {
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      jsonResponse({ commands: [{ name: 'review', description: 'Review the diff', origin: 'project' }], projectTrusted: true }),
    );

    const outcome = await fetchCommands('/work/app', fetcher);

    expect(outcome).toEqual({
      ok: true,
      commands: [{ name: 'review', description: 'Review the diff', origin: 'project' }],
      projectTrusted: true,
    });
    const call = fetcher.mock.calls[0]!;
    expect(call[0]).toBe('/api/code-space/commands');
    expect(call[1]).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(call[1]?.body))).toEqual({ rootPath: '/work/app' });
  });

  it('returns the server error message on an HTTP failure', async () => {
    const fetcher = vi.fn(async () => jsonResponse({ error: 'Invalid repository path' }, 400));

    const outcome = await fetchCommands('/nope', fetcher);

    expect(outcome).toEqual({ ok: false, error: 'Invalid repository path' });
  });

  it('reports a network failure without throwing', async () => {
    const fetcher = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });

    const outcome = await fetchCommands('/work/app', fetcher);

    expect(outcome).toEqual({ ok: false, error: 'Failed to fetch' });
  });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const started = vi.fn();
vi.mock('@/lib/code-space/runtime/mcp/remoteConnect', () => ({ startRemoteConnect: (...args: unknown[]) => started(...args) }));

import { startSignIn } from '../connectors/signIn';

describe('signing in to a remote server in the person’s own browser', () => {
  beforeEach(() => started.mockReset());

  it('returns the address the person opens, and nothing that could carry a password', async () => {
    started.mockResolvedValueOnce({ ok: true, authorizationUrl: 'https://auth.example.com/authorize?state=abc', alreadyAuthorized: false });
    const result = await startSignIn('invoice-tools');
    expect(result).toMatchObject({ ok: true, url: 'https://auth.example.com/authorize?state=abc' });
    expect(Object.keys(result).sort()).toEqual(['ok', 'text', 'url']);
    expect(started.mock.calls[0]?.[0]).toMatchObject({ serverName: 'invoice-tools' });
  });

  it('says so when the server is already signed in', async () => {
    started.mockResolvedValueOnce({ ok: true, authorizationUrl: '', alreadyAuthorized: true });
    await expect(startSignIn('invoice-tools')).resolves.toMatchObject({ ok: true, url: null, text: 'invoice-tools is already signed in.' });
  });

  it('passes on a refusal in plain words, such as an unapproved server', async () => {
    started.mockResolvedValueOnce({ ok: false, reason: 'not_approved', message: 'Approve this server in the configuration card before connecting it.' });
    await expect(startSignIn('invoice-tools')).resolves.toEqual({ ok: false, reason: 'Approve this server in the configuration card before connecting it.' });
  });
});

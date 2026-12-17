import { describe, expect, it } from 'vitest';
import { checkLocalRequest } from '../requestGuard';

const base = { method: 'POST', host: 'localhost:3000', origin: null, secFetchSite: null };

describe('checkLocalRequest', () => {
  it('allows same-origin browser requests and local non-browser clients', () => {
    expect(checkLocalRequest({ ...base, origin: 'http://localhost:3000', secFetchSite: 'same-origin' }).ok).toBe(true);
    expect(checkLocalRequest(base).ok).toBe(true);
    expect(checkLocalRequest({ ...base, host: '127.0.0.1:3000' }).ok).toBe(true);
    expect(checkLocalRequest({ ...base, host: '[::1]:3000' }).ok).toBe(true);
  });

  it('refuses a cross-site POST (CSRF), even text/plain simple requests', () => {
    expect(checkLocalRequest({ ...base, origin: 'https://evil.example', secFetchSite: 'cross-site' })).toMatchObject({ ok: false, status: 403 });
    expect(checkLocalRequest({ ...base, origin: 'https://evil.example' })).toMatchObject({ ok: false });
  });

  it('refuses DNS rebinding (non-loopback Host)', () => {
    expect(checkLocalRequest({ ...base, host: 'evil.example:3000', origin: 'http://evil.example:3000', secFetchSite: 'same-origin' }).ok).toBe(false);
  });

  it('honours CODOPTIC_ALLOWED_HOSTS', () => {
    expect(checkLocalRequest({ ...base, host: 'devbox.lan:3000', allowedHosts: 'devbox.lan' }).ok).toBe(true);
  });

  it('refuses opaque-origin mutations', () => {
    expect(checkLocalRequest({ ...base, origin: 'null' }).ok).toBe(false);
    expect(checkLocalRequest({ ...base, method: 'GET', origin: 'null' }).ok).toBe(true);
  });
});

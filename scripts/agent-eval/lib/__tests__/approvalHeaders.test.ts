// @vitest-environment node
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { approvalHeaders, resetApprovalHeaders } from '../token';

// Live probe P35: every probe that answers an approval card got 403, because the approve and reject routes need the
// page's approval cookie and a same-origin header on top of the API token (audit API-H1). A probe is a test client of
// the app under test, so it loads the page as a browser does, keeps the cookie it is given, and sends both.

const servers: http.Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  resetApprovalHeaders();
});

async function app(): Promise<{ url: string; pageLoads: () => number }> {
  let loads = 0;
  const server = http.createServer((req, res) => {
    if (req.url === '/' && req.headers['sec-fetch-dest'] === 'document') {
      loads += 1;
      res.setHeader('Set-Cookie', ['codoptic_token=tok; HttpOnly; Path=/', 'codoptic_approval=nonce-1; HttpOnly; Path=/; SameSite=Strict']);
      res.end('<html></html>');
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, pageLoads: () => loads };
}

describe('approvalHeaders', () => {
  it('sends the approval cookie and the same-origin header the page would, and keeps the extra headers', async () => {
    const { url } = await app();
    const headers = await approvalHeaders(url, { 'Content-Type': 'application/json' });
    expect(headers['Content-Type']).toBe('application/json');
    expect(headers['Sec-Fetch-Site']).toBe('same-origin');
    expect(headers.Cookie).toContain('codoptic_approval=nonce-1');
    expect(headers.Cookie).not.toContain('HttpOnly');
  });

  it('loads the page once per server, not once per answer', async () => {
    const { url, pageLoads } = await app();
    await approvalHeaders(url);
    await approvalHeaders(url);
    expect(pageLoads()).toBe(1);
  });

  it('still returns the token header, without a cookie, when the page cannot be loaded', async () => {
    const headers = await approvalHeaders('http://127.0.0.1:1', { 'X-Test': '1' });
    expect(headers['X-Test']).toBe('1');
    expect(headers.Cookie).toBeUndefined();
  });
});

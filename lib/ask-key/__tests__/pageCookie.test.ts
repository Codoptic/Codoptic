import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { proxy } from '@/proxy';

// A real request through the app's proxy: the ask page alone must hand the box the two cookies that POST /api/tic needs.
const HOST = '127.0.0.1:3230';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'askkey-cookie-'));
  vi.stubEnv('CODOPTIC_API_TOKEN_FILE', path.join(dir, 'api-token'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

// fetch's Request drops the Host header, which a real server always sends, so the headers are set on the request directly.
function request(url: string, headers: Record<string, string>, init: ConstructorParameters<typeof NextRequest>[1] = {}): NextRequest {
  const req = new NextRequest(url, init);
  Object.defineProperty(req, 'headers', { value: new Headers(headers) });
  return req;
}

const cookieOf = (response: Response, name: string) => {
  const line = response.headers.getSetCookie().find((item) => item.startsWith(`${name}=`));
  return line ? line.slice(name.length + 1).split(';')[0] : '';
};

describe('the ask page cookie', () => {
  it('is set by loading /ask alone, and lets the box send to Tic from that page', async () => {
    const page = proxy(request(`http://${HOST}/ask`, { host: HOST, 'sec-fetch-dest': 'document', 'sec-fetch-mode': 'navigate', 'sec-fetch-site': 'none' }));
    const session = cookieOf(page, 'codoptic_session');
    const approval = cookieOf(page, 'codoptic_approval');
    expect(session).not.toBe('');
    expect(approval).not.toBe('');

    const send = proxy(request(`http://${HOST}/api/tic`, {
      host: HOST,
      origin: `http://${HOST}`,
      'sec-fetch-site': 'same-origin',
      'sec-fetch-dest': 'empty',
      'content-type': 'application/json',
      cookie: `codoptic_session=${session}; codoptic_approval=${approval}`,
    }, { method: 'POST', body: JSON.stringify({ do: 'say', tic: 'tic_1', text: 'hi' }) }));
    expect(send.status).toBe(200);
    expect(send.headers.get('x-middleware-next')).toBe('1');
  });

  it('refuses the same send without the page cookie', () => {
    const send = proxy(request(`http://${HOST}/api/tic`, { host: HOST, origin: `http://${HOST}`, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' }, { method: 'POST', body: JSON.stringify({ do: 'say', tic: 'tic_1', text: 'hi' }) }));
    expect(send.status).toBe(401);
    expect(send.headers.get('x-middleware-next')).toBeNull();
  });
});

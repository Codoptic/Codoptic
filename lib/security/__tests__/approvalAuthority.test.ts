import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { proxy } from '../../../proxy';
import { APPROVAL_COOKIE, checkApprovalAuthority, getApprovalNonce, requiresApprovalAuthority, requiresApprovalNonce } from '../approvalAuthority';
import { NextRequest } from 'next/server';

const PINNED = 'pinned-test-token';
const APPROVE = 'http://localhost:3000/api/code-space/tool-calls/call-1/approve';
const REJECT = 'http://localhost:3000/api/code-space/tool-calls/call-1/reject';
const CANCEL = 'http://localhost:3000/api/code-space/runs/run-1/cancel';

let saved: { token?: string; file?: string };
let dir: string;

beforeAll(() => {
  saved = { token: process.env.CODOPTIC_API_TOKEN, file: process.env.CODOPTIC_API_TOKEN_FILE };
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-approval-'));
  process.env.CODOPTIC_API_TOKEN = PINNED;
  process.env.CODOPTIC_API_TOKEN_FILE = path.join(dir, 'api-token');
});

afterAll(() => {
  if (saved.token === undefined) delete process.env.CODOPTIC_API_TOKEN;
  else process.env.CODOPTIC_API_TOKEN = saved.token;
  if (saved.file === undefined) delete process.env.CODOPTIC_API_TOKEN_FILE;
  else process.env.CODOPTIC_API_TOKEN_FILE = saved.file;
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Builds a NextRequest with a Host header. `Request` refuses to set `host` (a forbidden header name), but a
 * real server always sends one, so the test attaches a Headers object the way the server would.
 */
function request(url: string, headers: Record<string, string>, method = 'POST') {
  const req = new NextRequest(url, { method });
  Object.defineProperty(req, 'headers', { value: new Headers({ host: new URL(url).host, ...headers }) });
  return req;
}

describe('approval nonce (audit API-H1)', () => {
  it('is never written to the token file or any folder the agent can read', () => {
    const nonce = getApprovalNonce();
    expect(nonce.length).toBeGreaterThanOrEqual(40);
    expect(nonce).not.toBe(PINNED);
    let written = '';
    try {
      written = readFileSync(process.env.CODOPTIC_API_TOKEN_FILE!, 'utf8');
    } catch {
      // No file was created: that is the expected outcome, since the token is pinned.
    }
    expect(written).not.toContain(nonce);
  });

  it('recognises only approve and reject decisions for a tool call', () => {
    expect(requiresApprovalAuthority('/api/code-space/tool-calls/call-1/approve')).toBe(true);
    // Declining grants nothing, so the token alone may decline (V4 point 1). It is no longer an approval route.
    expect(requiresApprovalAuthority('/api/code-space/tool-calls/call-1/reject')).toBe(false);
    expect(requiresApprovalAuthority('/api/code-space/skills/pending/decision')).toBe(true);
    // A lesson approved by the agent's own shell would teach every later run; the decision needs the approval cookie.
    expect(requiresApprovalAuthority('/api/code-space/learning/decision')).toBe(true);
    // Forgetting a memory and undoing a change are behind the same cookie as deleting a lesson.
    expect(requiresApprovalAuthority('/api/code-space/memories')).toBe(true);
    expect(requiresApprovalAuthority('/api/code-space/memories/undo')).toBe(true);
    expect(requiresApprovalAuthority('/api/code-space/memories/undo/extra')).toBe(false);
    expect(requiresApprovalAuthority('/api/code-space/learning')).toBe(false);
    expect(requiresApprovalAuthority('/api/code-space/skills/pending')).toBe(false);
    expect(requiresApprovalAuthority('/api/code-space/tool-calls/call-1')).toBe(false);
    expect(requiresApprovalAuthority('/api/code-space/runs/run-1/cancel')).toBe(false);
    // Permission rules decide what runs without asking, so changing them needs the same second secret.
    expect(requiresApprovalAuthority('/api/code-space/projects/proj-1/permissions')).toBe(true);
    expect(requiresApprovalAuthority('/api/code-space/projects/proj-1/permissions/extra')).toBe(false);
    expect(requiresApprovalAuthority('/api/code-space/projects/proj-1/tree')).toBe(false);
    // Search keys and the DuckDuckGo switch change what the agent may reach; the test button only reads.
    expect(requiresApprovalAuthority('/api/search/keys')).toBe(true);
    expect(requiresApprovalAuthority('/api/search/settings')).toBe(true);
    expect(requiresApprovalAuthority('/api/search/test')).toBe(false);
  });

  it('refuses a missing, wrong or non-same-origin credential', () => {
    const nonce = getApprovalNonce();
    expect(checkApprovalAuthority({ cookie: null, secFetchSite: 'same-origin' }).ok).toBe(false);
    expect(checkApprovalAuthority({ cookie: `${APPROVAL_COOKIE}=wrong`, secFetchSite: 'same-origin' }, nonce).ok).toBe(false);
    expect(checkApprovalAuthority({ cookie: `${APPROVAL_COOKIE}=${nonce}`, secFetchSite: null }, nonce).ok).toBe(false);
    expect(checkApprovalAuthority({ cookie: `${APPROVAL_COOKIE}=${nonce}`, secFetchSite: 'cross-site' }, nonce).ok).toBe(false);
    expect(checkApprovalAuthority({ cookie: `${APPROVAL_COOKIE}=${nonce}`, secFetchSite: 'same-origin' }, nonce).ok).toBe(true);
  });
});

describe('proxy and the approval routes (audit API-H1)', () => {
  it('refuses an approve that carries only the API token, even from the same origin', async () => {
    const res = await proxy(request(APPROVE, { authorization: `Bearer ${PINNED}`, 'sec-fetch-site': 'same-origin' }));
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('approval_refused');
  });

  it('lets a decline through with the API token alone (V4 point 1: declining grants nothing)', async () => {
    const res = await proxy(request(REJECT, { authorization: `Bearer ${PINNED}` }));
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });

  it('lets an approve through with the token, the approval cookie and a same-origin fetch', async () => {
    const res = await proxy(
      request(APPROVE, {
        authorization: `Bearer ${PINNED}`,
        cookie: `${APPROVAL_COOKIE}=${getApprovalNonce()}`,
        'sec-fetch-site': 'same-origin',
      }),
    );
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });

  it('refuses a write to a route nobody listed, and lets another agent start, steer and stop a run (audit F-08)', async () => {
    const UNLISTED = 'http://localhost:3000/api/code-space/a-route-added-later';
    const refused = await proxy(request(UNLISTED, { authorization: `Bearer ${PINNED}`, 'sec-fetch-site': 'same-origin' }));
    expect(refused.status).toBe(403);
    for (const url of [CANCEL, 'http://localhost:3000/api/code-space/runs/start', 'http://localhost:3000/api/code-space/runs/r1/steer', 'http://localhost:3000/api/code-space/agent']) {
      expect((await proxy(request(url, { authorization: `Bearer ${PINNED}` }))).headers.get('x-middleware-next'), url).toBe('1');
    }
    const allowed = await proxy(request(UNLISTED, { authorization: `Bearer ${PINNED}`, cookie: `${APPROVAL_COOKIE}=${getApprovalNonce()}`, 'sec-fetch-site': 'same-origin' }));
    expect(allowed.headers.get('x-middleware-next')).toBe('1');
  });

  it('asks for the approval secret on every phone settings write, and never on a read', async () => {
    for (const page of ['models', 'keys', 'alerts', 'schedules', 'tools']) {
      const url = `/api/phone/settings/${page}`;
      expect(requiresApprovalAuthority(url), url).toBe(true);
      expect(requiresApprovalNonce('POST', url), url).toBe(true);
      const res = await proxy(request(`http://localhost:3000${url}`, { authorization: `Bearer ${PINNED}`, 'sec-fetch-site': 'same-origin' }, 'POST'));
      expect(res.status, url).toBe(403);
    }
    expect(requiresApprovalAuthority('/api/phone/settings/keys/extra')).toBe(false);
  });

  it('lets a read through with the API token alone', async () => {
    const res = await proxy(request('http://localhost:3000/api/code-space/runs/active', { authorization: `Bearer ${PINNED}` }, 'GET'));
    expect(res.headers.get('x-middleware-next')).toBe('1');
  });

  it('asks for the nonce on every write and on the listed routes, and never on a plain read', () => {
    expect(requiresApprovalNonce('POST', '/api/code-space/runs/r1/rewind')).toBe(true);
    expect(requiresApprovalNonce('POST', '/api/code-space/runs/start/../../access')).toBe(true);
    expect(requiresApprovalNonce('delete', '/api/code-space/reviews/r1')).toBe(true);
    expect(requiresApprovalNonce('GET', '/api/code-space/projects/p1/tree')).toBe(false);
    expect(requiresApprovalNonce('GET', '/api/code-space/tool-calls/call-1/approve')).toBe(true);
  });

  it.each([
    ['PATCH', 'http://localhost:3000/api/code-space/projects/p1'],
    ['DELETE', 'http://localhost:3000/api/code-space/reviews/r1'],
    ['POST', 'http://localhost:3000/api/code-space/patches/p1/apply'],
  ])('refuses a %s to %s with the token alone', async (method, url) => {
    const res = await proxy(request(url, { authorization: `Bearer ${PINNED}`, 'sec-fetch-site': 'same-origin' }, method));
    expect(res.status).toBe(403);
  });

  it('does not hand the approval cookie to a client that sends no Fetch Metadata and only asks for HTML (a shell curl)', async () => {
    // A command the agent runs can ask for a page with Accept: text/html. A browser always says what kind of request it is.
    const shell = await proxy(request('http://localhost:3000/', { accept: 'text/html' }, 'GET'));
    expect(shell.headers.getSetCookie().join('\n')).not.toContain(APPROVAL_COOKIE);
  });

  it('gives a page load both cookies, and only to a same-origin document request', async () => {
    const page = await proxy(request('http://localhost:3000/', { 'sec-fetch-dest': 'document', 'sec-fetch-site': 'none' }, 'GET'));
    const cookies = page.headers.getSetCookie().join('\n');
    expect(cookies).toContain(`${APPROVAL_COOKIE}=`);
    expect(cookies).toContain('HttpOnly');
    expect(cookies).toContain('SameSite=strict');
    const crossSite = await proxy(request('http://localhost:3000/', { 'sec-fetch-dest': 'document', 'sec-fetch-site': 'cross-site' }, 'GET'));
    expect(crossSite.headers.getSetCookie().join('\n')).not.toContain(APPROVAL_COOKIE);
  });
});

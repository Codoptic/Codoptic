import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '../../../proxy';
import { APPROVAL_COOKIE, getApprovalNonce } from '../approvalAuthority';
import { TERMINAL_APPROVAL_HEADER, disableTerminalApproval, enableTerminalApproval, readTerminalApprovalSecret, terminalApprovalAllows, terminalApprovalFile, terminalApprovalOn } from '../terminalApproval';

const PINNED = 'pinned-test-token';
const BASE = 'http://localhost:3000';
const APPROVE = `${BASE}/api/code-space/tool-calls/call-1/approve`;
const REJECT = `${BASE}/api/code-space/tool-calls/call-1/reject`;
const SETTING = `${BASE}/api/settings/terminal-approval`;
const CANCEL = `${BASE}/api/code-space/runs/run-1/cancel`;

let saved: Record<string, string | undefined>;
let dir: string;
let file: string;

beforeAll(() => {
  saved = { token: process.env.CODOPTIC_API_TOKEN, file: process.env.CODOPTIC_API_TOKEN_FILE, state: process.env.CODOPTIC_STATE_DIR };
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-terminal-approval-'));
  process.env.CODOPTIC_API_TOKEN = PINNED;
  process.env.CODOPTIC_API_TOKEN_FILE = path.join(dir, 'api-token');
  process.env.CODOPTIC_STATE_DIR = path.join(dir, 'state');
  file = terminalApprovalFile();
});

afterAll(() => {
  for (const [key, envName] of [['token', 'CODOPTIC_API_TOKEN'], ['file', 'CODOPTIC_API_TOKEN_FILE'], ['state', 'CODOPTIC_STATE_DIR']] as const) {
    if (saved[key] === undefined) delete process.env[envName];
    else process.env[envName] = saved[key];
  }
  rmSync(dir, { recursive: true, force: true });
});

function request(url: string, headers: Record<string, string>, method = 'POST') {
  const req = new NextRequest(url, { method });
  Object.defineProperty(req, 'headers', { value: new Headers({ host: new URL(url).host, ...headers }) });
  return req;
}

const tokenOnly = { authorization: `Bearer ${PINNED}` };
const withSecret = (secret: string) => ({ ...tokenOnly, [TERMINAL_APPROVAL_HEADER]: secret });
const withCookie = { ...tokenOnly, cookie: `${APPROVAL_COOKIE}=${getApprovalNonce()}`, 'sec-fetch-site': 'same-origin' };

describe('trusting a folder from the comparison panel', () => {
  it('is only the page\'s: neither the token alone nor the terminal\'s own secret may press it', async () => {
    const url = `${BASE}/api/code-space/folder-trust`;
    expect((await proxy(request(url, tokenOnly))).status).toBe(403);
    expect((await proxy(request(url, { ...tokenOnly, 'sec-fetch-site': 'same-origin' }))).status).toBe(403);
    enableTerminalApproval(file);
    try {
      expect((await proxy(request(url, withSecret(readTerminalApprovalSecret(file))))).status).toBe(403);
    } finally {
      disableTerminalApproval(file);
    }
    expect((await proxy(request(url, withCookie))).headers.get('x-middleware-next')).toBe('1');
  });
});

describe('terminal approval secret file (V4 point 1)', () => {
  it('is off by default, and turning it on writes a 32-byte secret at 0600 in its own file', () => {
    expect(terminalApprovalOn(file)).toBe(false);
    enableTerminalApproval(file);
    expect(terminalApprovalOn(file)).toBe(true);
    const secret = readTerminalApprovalSecret(file);
    expect(Buffer.from(secret, 'base64url').length).toBe(32);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(path.basename(file)).not.toBe('api-token');
  });

  it('makes a new secret each time it is turned on', () => {
    const before = readTerminalApprovalSecret(file);
    enableTerminalApproval(file);
    expect(readTerminalApprovalSecret(file)).not.toBe(before);
  });

  it('turning it off deletes the file at once', () => {
    disableTerminalApproval(file);
    expect(existsSync(file)).toBe(false);
    expect(readTerminalApprovalSecret(file)).toBe('');
  });

  it('is never written into the API token file', () => {
    enableTerminalApproval(file);
    const secret = readTerminalApprovalSecret(file);
    expect(existsSync(process.env.CODOPTIC_API_TOKEN_FILE!) ? readFileSync(process.env.CODOPTIC_API_TOKEN_FILE!, 'utf8') : '').not.toContain(secret);
    disableTerminalApproval(file);
  });
});

describe('terminalApprovalAllows: one route, constant-time match', () => {
  it('allows only tool-calls/<id>/approve with the matching secret', () => {
    enableTerminalApproval(file);
    const secret = readTerminalApprovalSecret(file);
    expect(terminalApprovalAllows('/api/code-space/tool-calls/call-1/approve', secret, file)).toBe(true);
    expect(terminalApprovalAllows('/api/code-space/tool-calls/call-1/approve', `${secret}x`, file)).toBe(false);
    expect(terminalApprovalAllows('/api/code-space/tool-calls/call-1/approve', 'wrong', file)).toBe(false);
    expect(terminalApprovalAllows('/api/code-space/tool-calls/call-1/approve', '', file)).toBe(false);
    expect(terminalApprovalAllows('/api/code-space/tool-calls/call-1/approve', null, file)).toBe(false);
    for (const other of ['/api/code-space/tool-calls/call-1/reject', '/api/permission-rules', '/api/code-space/permission-rules', '/api/access', '/api/code-space/schedules', '/api/plugins', '/api/alerts/settings', '/api/phone/settings/models', '/api/code-space/memories', '/api/settings/terminal-approval']) {
      expect(terminalApprovalAllows(other, secret, file), other).toBe(false);
    }
    disableTerminalApproval(file);
  });

  it('allows nothing once the switch is off', () => {
    enableTerminalApproval(file);
    const secret = readTerminalApprovalSecret(file);
    disableTerminalApproval(file);
    expect(terminalApprovalAllows('/api/code-space/tool-calls/call-1/approve', secret, file)).toBe(false);
  });
});

describe('proxy with the real approve and decline routes (V4 point 1)', () => {
  it('approve with the token only is refused; decline with the token only is let through', async () => {
    expect((await proxy(request(APPROVE, tokenOnly))).status).toBe(403);
    expect((await proxy(request(REJECT, tokenOnly))).headers.get('x-middleware-next')).toBe('1');
  });

  it('approve with the switch on and the right secret is let through; a wrong one is refused', async () => {
    enableTerminalApproval(file);
    const secret = readTerminalApprovalSecret(file);
    expect((await proxy(request(APPROVE, withSecret(secret)))).headers.get('x-middleware-next')).toBe('1');
    const wrong = await proxy(request(APPROVE, withSecret('not-the-secret')));
    expect(wrong.status).toBe(403);
    expect(JSON.stringify(await wrong.json())).not.toContain(secret);
    disableTerminalApproval(file);
  });

  it('the secret reaches no other approval route, nor any other write', async () => {
    enableTerminalApproval(file);
    const secret = readTerminalApprovalSecret(file);
    for (const url of [
      `${BASE}/api/code-space/projects/proj-1/permissions`,
      `${BASE}/api/code-space/permission-rules`,
      `${BASE}/api/access`,
      `${BASE}/api/code-space/schedules`,
      `${BASE}/api/plugins`,
      `${BASE}/api/alerts/settings`,
      `${BASE}/api/phone/settings/models`,
      `${BASE}/api/code-space/memories`,
    ]) {
      expect((await proxy(request(url, withSecret(secret)))).status, url).toBe(403);
    }
    disableTerminalApproval(file);
  });

  it('with the switch off the same secret is refused at once', async () => {
    enableTerminalApproval(file);
    const secret = readTerminalApprovalSecret(file);
    disableTerminalApproval(file);
    expect((await proxy(request(APPROVE, withSecret(secret)))).status).toBe(403);
  });

  it('turning the switch on needs the page nonce: token and secret are not enough', async () => {
    expect((await proxy(request(SETTING, tokenOnly))).status).toBe(403);
    expect((await proxy(request(SETTING, withCookie))).headers.get('x-middleware-next')).toBe('1');
  });

  it('a run cancel still needs only the token', async () => {
    expect((await proxy(request(CANCEL, tokenOnly))).headers.get('x-middleware-next')).toBe('1');
  });
});

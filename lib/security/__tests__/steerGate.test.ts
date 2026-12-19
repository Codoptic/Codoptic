import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { proxy } from '../../../proxy';

// Audit T-SS1: a steer without the API token is refused before it reaches the run.

const PINNED = 'pinned-steer-token';
const STEER = 'http://localhost:3000/api/code-space/runs/run-1/steer';
let saved: { token?: string; file?: string };
let dir: string;

beforeAll(() => {
  saved = { token: process.env.CODOPTIC_API_TOKEN, file: process.env.CODOPTIC_API_TOKEN_FILE };
  dir = mkdtempSync(path.join(os.tmpdir(), 'codoptic-steer-'));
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

function request(headers: Record<string, string>) {
  const req = new NextRequest(STEER, { method: 'POST' });
  Object.defineProperty(req, 'headers', { value: new Headers({ host: 'localhost:3000', ...headers }) });
  return req;
}

describe('POST /runs/{id}/steer needs the API token (audit T-SS1)', () => {
  it('refuses a steer with no token with 401', async () => {
    const res = proxy(request({}));
    expect(res.status).toBe(401);
  });

  it('lets a steer through with the pinned token', () => {
    const res = proxy(request({ authorization: `Bearer ${PINNED}` }));
    expect(res.status).not.toBe(401);
  });
});

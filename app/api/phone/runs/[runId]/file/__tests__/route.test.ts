import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ phone: true, file: null as null | { ok: true; name: string; size: number; path: string; type: string; inline: boolean } }));
vi.mock('@/lib/remote/gate', () => ({
  phoneCaller: () => (state.phone ? { phoneId: 'p', confirmed: null } : null),
  notThePhone: () => Response.json({ error: { code: 'phone_only' } }, { status: 403 }),
}));
vi.mock('@/lib/remote/files', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/remote/files')>()),
  runFile: async () => state.file ?? { ok: false, status: 404, said: 'The run did not leave that file.' },
}));

import { GET } from '../route';

beforeEach(() => {
  state.phone = true;
  state.file = null;
});
afterEach(() => vi.clearAllMocks());

const call = () => GET(new Request('http://x/api/phone/runs/r1/file?path=a.html'), { params: Promise.resolve({ runId: 'r1' }) });

describe('the file route for a phone', () => {
  it('refuses a caller that is not the phone', async () => {
    state.phone = false;
    expect((await call()).status).toBe(403);
  });

  it('refuses a file the run did not leave, with the reason in words', async () => {
    const answer = await call();
    expect(answer.status).toBe(404);
    expect(await answer.json()).toEqual({ error: { code: 'not_sent', message: 'The run did not leave that file.' } });
  });

  it('sends an HTML file as a sandboxed download that cannot run script', async () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), 'codoptic-route-')), 'a.html');
    writeFileSync(file, '<script>alert(1)</script>');
    state.file = { ok: true, name: 'a.html', size: 26, path: file, type: 'text/plain; charset=utf-8', inline: false };
    const answer = await call();
    expect(answer.headers.get('content-disposition')).toMatch(/^attachment;/);
    expect(answer.headers.get('x-content-type-options')).toBe('nosniff');
    expect(answer.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
  });
});

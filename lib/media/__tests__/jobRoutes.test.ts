// @vitest-environment node
/** The picture job routes: a bad or unknown id is refused, and no answer carries a file path. */
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/pictures/jobs/[id]/route';
import { POST as STOP } from '@/app/api/pictures/jobs/[id]/stop/route';
import { POST as AGAIN } from '@/app/api/pictures/jobs/[id]/again/route';

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'job-routes-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(root, { recursive: true, force: true });
});

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

describe('the picture job routes', () => {
  it('refuses an id that is not a job id', async () => {
    expect((await GET(new Request('http://x'), ctx('../../etc/passwd'))).status).toBe(404);
    expect((await STOP(new Request('http://x', { method: 'POST' }), ctx('../x'))).status).toBe(404);
    expect((await AGAIN(new Request('http://x', { method: 'POST' }), ctx('no/slash'))).status).toBe(404);
  });

  it('says no such picture for an unknown job, with no path in the answer', async () => {
    const res = await GET(new Request('http://x'), ctx('abcdef123456'));
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain(root);
  });
});

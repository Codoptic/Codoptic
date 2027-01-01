import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDesign } from '@/lib/codesign/store';
import { writeJob } from '@/lib/codesign/variants/job';
import { newJob } from '@/lib/codesign/variants/run';
import { GET } from '../route';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-board-preview-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const get = (id: string, n: number, query = '') =>
  GET(new Request(`http://localhost/api/codesign/${id}/variants/${n}/board${query}`), { params: Promise.resolve({ id, n: String(n) }) });

describe('the board preview', () => {
  it('shows the design itself as n = 0, in a frame that cannot run script', async () => {
    const made = await createDesign({ title: 'Preview', kind: 'screen' });
    const res = await get(made.id, 0);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-security-policy')).toContain('sandbox');
    expect(await res.text()).toContain('data-board=');
  });

  it('refuses a version that is not finished, and a version number out of range', async () => {
    const made = await createDesign({ title: 'Unfinished', kind: 'screen' });
    const job = newJob({ designId: made.id, baseRevision: made.revision, request: 'A page', count: 2 });
    await writeJob(job);
    expect((await get(made.id, 1)).status).toBe(404);
    expect((await get(made.id, 7)).status).toBe(404);
  });
});

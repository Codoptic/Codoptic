/** The open route is called only with a path inside Tic's folder; a path outside is refused before anything runs. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/tic/files/open/route';

let folder: string;
let outside: string;
beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-open-route-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'tic-open-route-out-'));
  process.env.CODOPTIC_TIC_FILES = folder;
});
afterEach(async () => {
  delete process.env.CODOPTIC_TIC_FILES;
  await rm(folder, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

const post = (body: unknown) => POST(new Request('http://localhost/api/tic/files/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }));

describe('the open route', () => {
  it('refuses a file outside Tic\'s folder, before anything runs', async () => {
    await writeFile(path.join(outside, 'secret.docx'), 'x');
    const res = await post({ path: path.join(outside, 'secret.docx'), want: 'open' });
    expect(res.status).toBe(404);
  });

  it('refuses a body that is not the expected shape', async () => {
    const res = await post({ path: 'a.docx', want: 'run' });
    expect(res.status).toBe(400);
  });
});

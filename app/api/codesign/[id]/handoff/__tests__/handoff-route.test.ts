import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDesign } from '@/lib/codesign/store';
import { POST } from '../route';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-handoff-route-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

function post(id: string, body: unknown) {
  const req = new Request(`http://localhost/api/codesign/${id}/handoff`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return POST(req, { params: Promise.resolve({ id }) });
}

describe('the hand-off route', () => {
  it('stages a package and sends nothing when no project is named', async () => {
    const made = await createDesign({ title: 'Route hand-off', kind: 'screen' });
    const res = await post(made.id, {});
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.stamp).toMatch(/^\d{8}T\d{6}Z$/);
    expect(body.files).toEqual(expect.arrayContaining(['BRIEF.md']));
  });

  it('refuses to send with only half the request', async () => {
    const made = await createDesign({ title: 'Half hand-off', kind: 'screen' });
    expect((await post(made.id, { stamp: '20270101T000000Z' })).status).toBe(400);
  });

  it('sends a staged package into a named project folder', async () => {
    const made = await createDesign({ title: 'Send hand-off', kind: 'screen' });
    const staged = await (await post(made.id, {})).json();
    const project = await mkdtemp(path.join(os.tmpdir(), 'project-route-'));
    const res = await post(made.id, { stamp: staged.stamp, projectDir: project });
    expect(res.status).toBe(200);
    expect((await res.json()).files).toBeGreaterThan(0);
    await rm(project, { recursive: true, force: true });
  });

  it('refuses a missing design', async () => {
    expect((await post('0123456789ab', {})).status).toBe(404);
  });
});

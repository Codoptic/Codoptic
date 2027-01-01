import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyChange, createDesign, readDesign } from '@/lib/codesign/store';
import { writeJob, readJob } from '@/lib/codesign/variants/job';
import { newJob } from '@/lib/codesign/variants/run';
import { POST, GET } from '../route';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-versions-route-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

async function sample() {
  const made = await createDesign({ title: 'Route versions', kind: 'screen' });
  return made;
}

function post(id: string, body: unknown) {
  const req = new Request(`http://localhost/api/codesign/${id}/variants`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return POST(req, { params: Promise.resolve({ id }) });
}
const get = (id: string) => GET(new Request(`http://localhost/api/codesign/${id}/variants`), { params: Promise.resolve({ id }) });

describe('the versions route: refusals in plain words', () => {
  it('says there is no such design', async () => {
    const res = await post('0123456789abcdef', { action: 'start', message: 'x', count: 3 });
    expect(res.status).toBe(404);
  });

  it('refuses a count outside two to six, and starts nothing', async () => {
    const made = await sample();
    const res = await post(made.id, { action: 'start', message: 'A page', count: 9 });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Choose 2 to 6 versions.');
    expect((await get(made.id).then((r) => r.json())).job).toBeNull();
  });

  it('asks for what to make before it starts', async () => {
    const made = await sample();
    const res = await post(made.id, { action: 'start', count: 3 });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('Say what to make, then try again.');
  });

  it('has no job to keep, and says so', async () => {
    const made = await sample();
    const res = await post(made.id, { action: 'keep', n: 1 });
    expect(res.status).toBe(400);
  });

  it('refuses a Keep after the design changed, and names the reason', async () => {
    const made = await sample();
    const job = newJob({ designId: made.id, baseRevision: made.revision, request: 'A page', count: 2 });
    job.versions[0]!.status = 'done';
    job.versions[0]!.copyId = made.id;
    await writeJob(job);
    const moved = await applyChange(made.id, { base: made.revision, by: 'person', ops: [{ op: 'title', title: 'Moved' }], requestId: 'moved-route' });
    expect(moved.ok).toBe(true);
    const before = JSON.stringify(await readDesign(made.id));
    const res = await post(made.id, { action: 'keep', n: 1 });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toContain('Keep is refused');
    expect(JSON.stringify(await readDesign(made.id))).toBe(before);
    expect((await readJob(made.id))?.state).toBe('stopped');
  });

  it('says that stopping with nothing running stops nothing', async () => {
    const made = await sample();
    const res = await post(made.id, { action: 'stop' });
    expect(await res.json()).toEqual({ stopped: false });
  });
});

describe('the versions route: the way out, the paid question and names', () => {
  it('a paid model is asked first: nothing starts without a yes (a free model is not asked: see directions.test)', async () => {
    const made = await sample();
    const paid = await post(made.id, { action: 'start', message: 'A page', count: 2, providerId: 'openai', model: 'x', apiKey: 'k' });
    expect(paid.status).toBe(409);
    expect(((await paid.json()) as { needsYes?: boolean }).needsYes).toBe(true);
    expect(await readJob(made.id)).toBeNull();
  });

  it('a direction the person types that goes against a calm request is refused in words, and nothing starts', async () => {
    const made = await sample();
    const res = await post(made.id, { action: 'start', message: 'a calm page', count: 2, names: ['High contrast'], providerId: 'freerouter' });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toMatch(/calm/);
  });

  it('directions are named from the request, and a model that is not set up gives the fixed list', async () => {
    const made = await sample();
    const res = await post(made.id, { action: 'directions', message: 'a calm page', count: 3 });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { names: string[]; source: string };
    expect(body.names).toHaveLength(3);
    expect(body.names).not.toContain('High contrast');
  });

  it('discard leaves no job, and the design is as it was', async () => {
    const made = await sample();
    const before = JSON.stringify(await readDesign(made.id));
    const job = newJob({ designId: made.id, baseRevision: made.revision, request: 'A page', count: 2 });
    await writeJob(job);
    const res = await post(made.id, { action: 'discard' });
    expect(res.status).toBe(200);
    expect(await readJob(made.id)).toBeNull();
    expect(JSON.stringify(await readDesign(made.id))).toBe(before);
    const state = (await (await get(made.id)).json()) as { job: unknown };
    expect(state.job).toBeNull();
  });
});


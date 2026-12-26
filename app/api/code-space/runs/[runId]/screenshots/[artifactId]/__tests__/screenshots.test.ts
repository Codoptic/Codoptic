// @vitest-environment node
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const events = vi.hoisted(() => ({ list: vi.fn() }));
vi.mock('@/lib/code-space/runtime', () => ({ getEventStore: () => ({ list: events.list }) }));

import { GET } from '../route';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
let root: string;
let runDir: string;
let artifactFile: string;
let picturePath: string;

const get = (runId: string, artifactId: string) =>
  GET(new Request('http://127.0.0.1/api'), { params: Promise.resolve({ runId, artifactId }) });

const shotEvent = (artifactId: string, artifactPath: string) => ({
  type: 'browser.screenshot.created',
  payload: { artifact: { artifactId, path: artifactPath }, url: 'http://localhost/', title: 'Home' },
});

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'shots-'));
  runDir = path.join(root, 'runs', 'run-1');
  await fs.mkdir(path.join(runDir, 'artifacts'), { recursive: true });
  await fs.mkdir(path.join(runDir, 'browser'), { recursive: true });
  picturePath = path.join(runDir, 'browser', 'home-1.png');
  await fs.writeFile(picturePath, PNG);
  artifactFile = path.join(runDir, 'artifacts', 'artifact-1.txt');
  await fs.writeFile(artifactFile, picturePath, 'utf8');
  events.list.mockReset();
});

afterEach(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('GET /runs/{runId}/screenshots/{artifactId}', () => {
  it('serves the PNG a run recorded, with no script and no caching', async () => {
    events.list.mockResolvedValue([shotEvent('artifact-1', artifactFile)]);
    const res = await get('run-1', 'artifact-1');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it('serves a JPEG too, which is what the person\'s own browser gives', async () => {
    const jpeg = path.join(runDir, 'browser', 'tab-7-1.jpg');
    await fs.writeFile(jpeg, 'jpeg bytes');
    await fs.writeFile(artifactFile, jpeg, 'utf8');
    events.list.mockResolvedValue([shotEvent('artifact-1', artifactFile)]);
    const res = await get('run-1', 'artifact-1');
    expect([res.status, res.headers.get('content-type')]).toEqual([200, 'image/jpeg']);
  });

  it('404s an artifact no event in this run recorded', async () => {
    events.list.mockResolvedValue([shotEvent('artifact-other', artifactFile)]);
    expect((await get('run-1', 'artifact-1')).status).toBe(404);
  });

  it('404s when the event named the artifact but is not a screenshot event', async () => {
    events.list.mockResolvedValue([{ type: 'browser.console.message', payload: { artifact: { artifactId: 'artifact-1', path: artifactFile } } }]);
    expect((await get('run-1', 'artifact-1')).status).toBe(404);
  });

  it('refuses a recorded artifact whose pointer names a picture outside the run browser folder', async () => {
    const outside = path.join(root, 'secret.png');
    await fs.writeFile(outside, PNG);
    await fs.writeFile(artifactFile, outside, 'utf8');
    events.list.mockResolvedValue([shotEvent('artifact-1', artifactFile)]);
    expect((await get('run-1', 'artifact-1')).status).toBe(404);
  });

  it('refuses a pointer to a file that is not a PNG', async () => {
    const notPng = path.join(runDir, 'browser', 'notes.txt');
    await fs.writeFile(notPng, 'not a picture');
    await fs.writeFile(artifactFile, notPng, 'utf8');
    events.list.mockResolvedValue([shotEvent('artifact-1', artifactFile)]);
    expect((await get('run-1', 'artifact-1')).status).toBe(404);
  });

  it('refuses an artifact file that is not inside this run folder', async () => {
    const elsewhere = path.join(root, 'runs', 'run-2', 'artifacts', 'artifact-1.txt');
    await fs.mkdir(path.dirname(elsewhere), { recursive: true });
    await fs.writeFile(elsewhere, picturePath, 'utf8');
    events.list.mockResolvedValue([shotEvent('artifact-1', elsewhere)]);
    expect((await get('run-1', 'artifact-1')).status).toBe(404);
  });

  it('404s when the recorded picture has been deleted, without a file path in the reply', async () => {
    await fs.rm(picturePath);
    events.list.mockResolvedValue([shotEvent('artifact-1', artifactFile)]);
    const res = await get('run-1', 'artifact-1');
    expect(res.status).toBe(404);
    expect(JSON.stringify(await res.json())).not.toContain(root);
  });
});

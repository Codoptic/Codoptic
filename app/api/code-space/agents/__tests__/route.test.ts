// @vitest-environment node
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET, POST } from '../route';

let userRoot: string;
let saved: string | undefined;
beforeEach(async () => {
  userRoot = await mkdtemp(path.join(process.cwd(), '.tmp-agents-route-'));
  saved = process.env.CODOPTIC_AGENTS_DIR;
  process.env.CODOPTIC_AGENTS_DIR = userRoot;
  await mkdir(userRoot, { recursive: true });
});
afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_AGENTS_DIR;
  else process.env.CODOPTIC_AGENTS_DIR = saved;
  await rm(userRoot, { recursive: true, force: true });
});

describe('/api/code-space/agents', () => {
  it('saves a helper on this computer and lists it back', async () => {
    const created = await POST(new Request('http://localhost/api/code-space/agents', { method: 'POST', body: JSON.stringify({ name: 'reviewer', description: 'Reviews a diff', brief: 'Be blunt.', tools: ['read_file'] }) }));
    expect(created.status).toBe(200);
    expect(await readFile(path.join(userRoot, 'reviewer.md'), 'utf8')).toContain('Be blunt.');
    const listed = await (await GET(new Request('http://localhost/api/code-space/agents'))).json();
    expect(listed.agents).toContainEqual(expect.objectContaining({ name: 'reviewer', origin: 'user', description: 'Reviews a diff', brief: 'Be blunt.', editable: true }));
  });

  it('refuses a helper with no instructions, and a project helper with no project', async () => {
    expect((await POST(new Request('http://localhost/api/code-space/agents', { method: 'POST', body: JSON.stringify({ name: 'reviewer', description: 'Reviews' }) }))).status).toBe(400);
    expect((await POST(new Request('http://localhost/api/code-space/agents', { method: 'POST', body: JSON.stringify({ name: 'reviewer', description: 'Reviews', brief: 'Be blunt.', origin: 'project' }) }))).status).toBe(400);
  });
});

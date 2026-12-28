// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET } from '../route';

let repo: string;
beforeEach(async () => {
  repo = await mkdtemp(path.join(process.cwd(), '.tmp-review-eval-route-'));
});
afterEach(async () => {
  await rm(repo, { recursive: true, force: true });
});

describe('/api/code-space/review-eval', () => {
  it('says where to put the cases when the project has none, without calling a model', async () => {
    const listed = await GET(new Request(`http://localhost/api/code-space/review-eval?root=${encodeURIComponent(repo)}`));
    expect(listed.status).toBe(200);
    const body = await listed.json() as { code?: number; output?: string };
    expect(body.code).toBe(2);
    expect(body.output).toMatch(/review-eval\/cases/);
  });

  it('asks for a project when none is named', async () => {
    expect((await GET(new Request('http://localhost/api/code-space/review-eval'))).status).toBe(400);
  });
});

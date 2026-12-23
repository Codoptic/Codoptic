import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { makeRepo } from '@/lib/diagram-drift/__tests__/fixtures';
import { POST } from '@/app/api/diagram-drift/route';

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function post(body: unknown): Request {
  return new Request('http://127.0.0.1/api/diagram-drift', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('POST /api/diagram-drift', () => {
  it('returns the drift report for a repository', async () => {
    const { root, commit } = makeRepo({ 'src/session.ts': 'a\nsession\n' }, process.cwd());
    cleanup.push(root);
    const res = await POST(post({ rootPath: root, dsl: 'Session [source: "src/session.ts:2"]', commit }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { unchanged: number; checked: number };
    expect(body.checked).toBe(1);
    expect(body.unchanged).toBe(1);
  });

  it('refuses a root that is not an absolute folder path it can guard', async () => {
    const res = await POST(post({ rootPath: '', dsl: 'A', commit: null }));
    expect(res.status).toBe(400);
  });

  it('refuses a commit value that is not a commit id, such as a git option', async () => {
    const { root } = makeRepo({ 'a.ts': 'x\n' }, process.cwd());
    cleanup.push(root);
    const res = await POST(post({ rootPath: root, dsl: 'A [source: "a.ts"]', commit: '--upload-pack=evil' }));
    expect(res.status).toBe(400);
  });

  it('refuses a missing repository folder', async () => {
    const res = await POST(post({ rootPath: '/definitely/not/here/codoptic-drift', dsl: 'A', commit: null }));
    expect(res.status).toBe(400);
  });

  it('refuses a malformed body', async () => {
    const res = await POST(post({ dsl: 'A' }));
    expect(res.status).toBe(400);
  });
});

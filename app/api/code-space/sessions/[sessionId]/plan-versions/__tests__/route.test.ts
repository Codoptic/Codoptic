// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordPlanVersion } from '@/lib/code-space/runtime/planVersions';
import { POST } from '../route';

// The path guard refuses system temp folders, so the project folder sits under the repo's cache folder.
let root = '';
beforeEach(() => {
  mkdirSync(path.join(process.cwd(), '.codoptic-cache'), { recursive: true });
  root = mkdtempSync(path.join(process.cwd(), '.codoptic-cache', 'plan-versions-route-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const call = (sessionId: string, body: unknown) =>
  POST(
    new Request(`http://localhost/api/code-space/sessions/${sessionId}/plan-versions`, {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }) as unknown as Parameters<typeof POST>[0],
    { params: Promise.resolve({ sessionId }) },
  );

describe('POST /api/code-space/sessions/[sessionId]/plan-versions', () => {
  it('lists the versions of the session, oldest first, with the latest named', async () => {
    await recordPlanVersion(root, 'session-1', { filePath: '.agent/plans/a.md', createdAt: 1, task: 'T' });
    await recordPlanVersion(root, 'session-1', { filePath: '.agent/plans/b.md', createdAt: 2, parentFilePath: '.agent/plans/a.md', comments: 'x' });
    const response = await call('session-1', { projectRoot: root });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { versions: Array<{ filePath: string }>; latest: string };
    expect(body.versions.map((item) => item.filePath)).toEqual(['.agent/plans/a.md', '.agent/plans/b.md']);
    expect(body.latest).toBe('.agent/plans/b.md');
  });

  it('answers an unknown session with an empty list', async () => {
    const body = (await (await call('nobody', { projectRoot: root })).json()) as { versions: unknown[]; latest: unknown };
    expect(body).toEqual({ versions: [], latest: null });
  });

  it('refuses an empty project path, a missing body and a path the guard blocks', async () => {
    expect((await call('session-1', { projectRoot: '' })).status).toBe(400);
    expect((await call('session-1', 'not json')).status).toBe(400);
    expect((await call('session-1', { projectRoot: '/var/folders/x/y' })).status).toBe(400);
  });
});

// @vitest-environment node
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POST } from '../route';

let root: string;

beforeAll(() => {
  // The path guard blocks the system temp folder, so the fixture lives under the home folder.
  root = mkdtempSync(path.join(os.homedir(), 'change-diagram-test-'));
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src', 'a.ts'), "import { b } from './b';\nexport const a = b;\n");
  writeFileSync(path.join(root, 'src', 'b.ts'), 'export const b = 2;\n');
  writeFileSync(path.join(root, '.env'), 'SECRET=1\n');
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const request = (body: unknown) =>
  new Request('http://localhost/api/code-space/change-diagram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }) as unknown as Parameters<typeof POST>[0];

describe('POST /api/code-space/change-diagram', () => {
  it('builds the before and after picture from the recorded before-content and the files now', async () => {
    const response = await POST(request({ rootPath: root, changes: [{ path: 'src/a.ts', beforeContent: 'export const a = 1;\n' }] }));
    expect(response.status).toBe(200);
    const json = (await response.json()) as { status: string; edges: Array<{ status: string }>; dsl: Record<string, string | null> };
    expect(json.status).toBe('ok');
    expect(json.edges).toEqual([{ from: 'src/a.ts', to: 'src/b.ts', status: 'added' }]);
    expect(json.dsl.after).toMatch(/\+ import added/);
    expect(json.dsl.before).not.toMatch(/\+ import added/);
  });

  it('answers empty when only non-code files changed', async () => {
    const response = await POST(request({ rootPath: root, changes: [{ path: 'README.md', beforeContent: 'x' }] }));
    expect(await response.json()).toMatchObject({ status: 'empty' });
  });

  it('does not call a file removed when it is still there but cannot be read', async () => {
    symlinkSync(os.tmpdir(), path.join(root, 'src', 'link.ts'));
    const response = await POST(request({ rootPath: root, changes: [{ path: 'src/a.ts', beforeContent: '' }, { path: 'src/link.ts', beforeContent: 'x' }] }));
    const text = JSON.stringify(await response.json());
    expect(text).toContain('src/a.ts');
    expect(text).not.toContain('link.ts');
  });

  it('leaves secret files out of the picture without an error', async () => {
    const response = await POST(request({ rootPath: root, changes: [{ path: '.env', beforeContent: 'SECRET=0\n' }] }));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: 'empty' });
  });

  it('refuses a changed path that leaves the project', async () => {
    const response = await POST(request({ rootPath: root, changes: [{ path: '../outside.ts', beforeContent: 'x' }] }));
    expect(response.status).toBe(400);
    expect(JSON.stringify(await response.json())).not.toContain(root);
  });

  it('rejects a missing project and a malformed body without echoing paths', async () => {
    const missing = await POST(request({ rootPath: path.join(root, 'nope'), changes: [] }));
    expect(missing.status).toBe(400);
    const malformed = await POST(request({ rootPath: root, changes: 'nope' }));
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: 'Invalid request body' });
  });
});

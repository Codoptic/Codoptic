import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDesign, readDesign } from '@/lib/codesign/store';
import { POST } from '../route';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-system-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

function post(id: string, body: unknown) {
  const req = new Request(`http://localhost/api/codesign/${id}/system`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return POST(req, { params: Promise.resolve({ id }) });
}

describe('importing a design system', () => {
  it('takes the CSS variables as tokens, in one History step, and says what it refused', async () => {
    const made = await createDesign({ title: 'Import check' });
    const css = ':root {\n  --colour-ink: #1d1b16;\n  --colour-paper: #f7f4ee;\n  --space-2: 8px;\n  --bad: url(javascript:alert(1));\n}';
    const res = await post(made.id, { kind: 'css', text: css, base: made.revision });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.imported).toBeGreaterThanOrEqual(3);
    expect(body.refused).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'bad' })]));
    const design = await readDesign(made.id);
    expect(design?.tokens.map((t) => t.name)).toEqual(expect.arrayContaining(['colour-ink', 'colour-paper', 'space-2']));
    expect(design?.tokens.map((t) => t.name)).not.toContain('bad');
  });

  it('refuses a file with nothing to import, without changing the design', async () => {
    const made = await createDesign({ title: 'Empty import' });
    const res = await post(made.id, { kind: 'css', text: 'body { margin: 0 }', base: made.revision });
    expect(res.status).toBe(422);
    expect((await readDesign(made.id))?.revision).toBe(made.revision);
  });

  it('refuses an import built on an old revision, and returns the present design', async () => {
    const made = await createDesign({ title: 'Stale import' });
    const first = await post(made.id, { kind: 'css', text: ':root { --colour-ink: #111111; }', base: made.revision });
    expect(first.status).toBe(200);
    const stale = await post(made.id, { kind: 'css', text: ':root { --colour-ink: #222222; }', base: made.revision });
    expect(stale.status).toBe(409);
    const body = await stale.json();
    expect(body.design).toBeTruthy();
  });

  it('refuses a source kind it does not know and fields it does not know', async () => {
    const made = await createDesign({ title: 'Bad kind' });
    expect((await post(made.id, { kind: 'sketch', text: 'x', base: made.revision })).status).toBe(400);
    expect((await post(made.id, { kind: 'css', text: ':root{--a:#000}', base: made.revision, extra: 1 })).status).toBe(400);
  });
});

import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyChange, createDesign } from '@/lib/codesign/store';
import type { DesignOp } from '@/lib/codesign/types';
import { GET } from '../route';
import { thumbCacheKey } from '../cache';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-thumb-'));
  process.env.CODOPTIC_STATE_DIR = root;
}, 60_000);
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

const get = (id: string) => GET(new Request(`http://localhost/api/codesign/${id}/export/thumb`), { params: Promise.resolve({ id }) });

describe('the home picture of a design', () => {
  it('draws the first board as a PNG at its size, and draws it again after an edit', async () => {
    const made = await createDesign({ title: 'Thumb', kind: 'poster' });
    const first = await get(made.id);
    expect(first.status).toBe(200);
    expect(first.headers.get('content-type')).toBe('image/png');
    const bytes = Buffer.from(await first.arrayBuffer());
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(bytes.readUInt32BE(16)).toBe(1080);
    expect(bytes.readUInt32BE(20)).toBe(1350);

    const ops: DesignOp[] = [{ op: 'insert', board: made.boards[0]!.id, at: { parent: 'root' }, element: { id: 'h', tag: 'h1', style: { margin: '0' }, children: [{ text: 'Hi' }] } }];
    await applyChange(made.id, { base: made.revision, by: 'person', ops, requestId: 'thumb-edit' });
    expect(thumbCacheKey(made.id, made.revision)).not.toBe(thumbCacheKey(made.id, made.revision + 1));
    expect((await get(made.id)).status).toBe(200);
  }, 120_000);

  it('says there is no such design', async () => {
    expect((await get('0123456789abcdef')).status).toBe(404);
  });
});

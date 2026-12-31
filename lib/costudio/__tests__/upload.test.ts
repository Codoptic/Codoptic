import { promises as fs } from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keepUpload } from '../upload';
import { createProject, readAsset } from '../store';

const SCRATCH = '/private/tmp/claude-502/s/189133563012/scratchpad/c3join';
let root = '';
const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 300 }, (_, i) => i % 251)]);

function streamOf(bytes: Uint8Array, chunk = 64): ReadableStream<Uint8Array> {
  let at = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (at >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(at, at + chunk));
      at += chunk;
    },
  });
}

beforeAll(async () => {
  await fs.mkdir(SCRATCH, { recursive: true });
  root = await fs.mkdtemp(path.join(SCRATCH, 'upload-'));
  process.env.CODOPTIC_STATE_DIR = root;
});
afterAll(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

describe('a picture the person uploads', () => {
  it('is streamed to the film, and can be read back by its hash', async () => {
    const p = await createProject({ idea: 'A rainy window.' });
    const kept = await keepUpload(p.id, 'picture', streamOf(png), 10 * 1024 * 1024);
    expect(kept.ok).toBe(true);
    if (!kept.ok) return;
    expect(kept).toMatchObject({ kind: 'picture', ext: 'png', mime: 'image/png', size: png.length });
    expect(await readAsset(p.id, kept.hash)).toMatchObject({ mime: 'image/png', size: png.length });
  });

  it('is refused above its size limit, while it is still arriving, and keeps nothing', async () => {
    const p = await createProject({ idea: 'A rainy window.' });
    const big = new Uint8Array(4096).fill(7);
    big.set(png.slice(0, 8), 0);
    const refused = await keepUpload(p.id, 'picture', streamOf(big, 512), 1024);
    expect(refused).toMatchObject({ ok: false, status: 413 });
    const left = await fs.readdir(path.join(root, 'costudio', 'uploads')).catch(() => []);
    expect(left).toEqual([]);
  });

  it('is refused when its bytes are not the kind it says it is', async () => {
    const p = await createProject({ idea: 'A rainy window.' });
    const text = new TextEncoder().encode('This is not a picture at all.');
    const refused = await keepUpload(p.id, 'picture', streamOf(text), 1024);
    expect(refused).toMatchObject({ ok: false, status: 422 });
  });

  it('is refused for a film that does not exist', async () => {
    const refused = await keepUpload('0123456789abcdef', 'picture', streamOf(png), 1024 * 1024);
    expect(refused).toMatchObject({ ok: false, status: 404 });
  });
});

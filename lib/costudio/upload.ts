/**
 * A picture, sound or clip the person uploads, streamed to a temporary file as it arrives so the whole file is never held in
 * memory. The size limit is checked while it arrives, and the type is checked from its first bytes; a refused file is removed.
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { checkAsset, type AssetKind } from './assets';
import { adoptAssetFile, costudioRoot, readProject } from './store';

/** The first bytes kept to read the file's type. Every picture, sound and clip says what it is in its first few kilobytes. */
const HEAD_BYTES = 64 * 1024;

export type UploadOutcome =
  | { ok: true; hash: string; ext: string; mime: string; kind: AssetKind; size: number }
  | { ok: false; status: 400 | 404 | 413 | 422; reason: string };

export async function keepUpload(id: string, kind: AssetKind, body: ReadableStream<Uint8Array> | null, limit: number): Promise<UploadOutcome> {
  if (!(await readProject(id))) return { ok: false, status: 404, reason: 'There is no such film.' };
  if (!body) return { ok: false, status: 400, reason: 'The upload is empty.' };
  const dir = path.join(costudioRoot(), 'uploads');
  await fs.mkdir(dir, { recursive: true });
  const temp = path.join(dir, `${randomBytes(8).toString('hex')}.part`);
  const hash = createHash('sha256');
  let size = 0;
  let head: Uint8Array<ArrayBuffer> = new Uint8Array(0);
  let refused: UploadOutcome | null = null;
  const reader = body.getReader();
  const file = await fs.open(temp, 'w', 0o600);
  try {
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      const value = chunk as Uint8Array<ArrayBuffer>;
      size += value.byteLength;
      if (size > limit) {
        refused = { ok: false, status: 413, reason: `A ${kind} can be at most ${limit / (1024 * 1024)} MB.` };
        await reader.cancel().catch(() => undefined);
        break;
      }
      if (head.byteLength < HEAD_BYTES) head = concat(head, value.subarray(0, HEAD_BYTES - head.byteLength));
      hash.update(value);
      await file.write(value);
    }
  } finally {
    await file.close();
  }
  try {
    if (refused) return refused;
    const checked = checkAsset(kind, head);
    if (!checked.ok) return { ok: false, status: 422, reason: checked.reason };
    const digest = hash.digest('hex');
    await adoptAssetFile(id, digest, checked.ext, temp);
    return { ok: true, hash: digest, ext: checked.ext, mime: checked.mime, kind, size };
  } finally {
    await fs.rm(temp, { force: true });
  }
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(a.byteLength + b.byteLength);
  out.set(a, 0);
  out.set(b, a.byteLength);
  return out;
}

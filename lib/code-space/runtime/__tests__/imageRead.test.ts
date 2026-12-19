// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import type { ToolCall } from '@/lib/agent/providers';
import { imageSize } from '../tools/richRead';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { alreadyRead } from './alreadyRead';

// read_file on an image: a model that takes images gets the picture (downscaled, size-limited); any other model gets
// the description it always got, so nothing is lost and nothing is sent to a model that would reject it.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-image-read-'));
  await mkdir(path.join(root, 'shots'), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const png = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } } }).png().toBuffer();

function ctx(imageInput: boolean | undefined): CodeAgentContext {
  return {
    root, runId: 'r', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', emit: () => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: alreadyRead(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), imageInput,
  } as unknown as CodeAgentContext;
}
const read = (c: CodeAgentContext, file: string) => new ToolExecutor().execute({ id: 'r1', name: 'read_file', input: { path: file } } as ToolCall, c);
const dims = (image: { data: string }) => imageSize(new Uint8Array(Buffer.from(image.data, 'base64')));

describe('read_file on an image', () => {
  it('returns the picture to a model that takes images, with its facts in the text', async () => {
    await writeFile(path.join(root, 'shots', 'a.png'), await png(400, 300));
    const result = await read(ctx(true), 'shots/a.png');
    expect(result.isError).toBeFalsy();
    expect(result.images).toHaveLength(1);
    expect(result.images![0]).toMatchObject({ mediaType: 'image/png' });
    expect(dims(result.images![0]!)).toEqual({ width: 400, height: 300 });
    expect(result.content).toMatch(/shots\/a\.png is a PNG image, 400 x 300 pixels/);
    expect(result.content).not.toMatch(/analyze_image/);
  });

  it('describes the file in words when the model cannot take images, with no picture attached', async () => {
    await writeFile(path.join(root, 'shots', 'a.png'), await png(40, 30));
    for (const flag of [false, undefined]) {
      const result = await read(ctx(flag), 'shots/a.png');
      expect(result.images).toBeUndefined();
      expect(result.content).toMatch(/is a PNG image, 40 x 30 pixels/);
    }
  });

  it('shrinks a large picture so its longest side is at most 1568 pixels', async () => {
    await writeFile(path.join(root, 'shots', 'big.png'), await png(4000, 2000));
    const result = await read(ctx(true), 'shots/big.png');
    expect(result.images).toHaveLength(1);
    const size = dims(result.images![0]!)!;
    expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(1568);
    expect(size.width / size.height).toBeCloseTo(2, 1);
    expect(result.content).toMatch(/4000 x 2000/);
    expect(result.content).toMatch(/shown at 1568 x 784/);
  });

  it('keeps the original bytes of a small picture', async () => {
    const bytes = await png(64, 64);
    await writeFile(path.join(root, 'shots', 's.png'), bytes);
    const result = await read(ctx(true), 'shots/s.png');
    expect(Buffer.from(result.images![0]!.data, 'base64').equals(bytes)).toBe(true);
  });

  it('passes a GIF through with its own media type', async () => {
    const raw = await sharp(await png(50, 50)).raw().toBuffer({ resolveWithObject: true });
    await writeFile(path.join(root, 'shots', 'x.gif'), await sharp(raw.data, { raw: raw.info }).gif().toBuffer());
    const result = await read(ctx(true), 'shots/x.gif');
    expect(result.images![0]!.mediaType).toBe('image/gif');
  });

  it('falls back to the description for a file that is not an image, or is too big to send', async () => {
    await writeFile(path.join(root, 'shots', 'fake.png'), 'this is not a png at all');
    const fake = await read(ctx(true), 'shots/fake.png');
    expect(fake.images).toBeUndefined();
    expect(fake.isError).toBeFalsy();
    expect(fake.content).toMatch(/fake\.png/);
    await writeFile(path.join(root, 'shots', 'huge.png'), Buffer.concat([await png(10, 10), Buffer.alloc(21 * 1024 * 1024)]));
    const huge = await read(ctx(true), 'shots/huge.png');
    expect(huge.images).toBeUndefined();
    expect(huge.content).toMatch(/too large to send/i);
  });

  it('never sends a picture from outside the project', async () => {
    const result = await read(ctx(true), '../outside.png');
    expect(result.images).toBeUndefined();
    expect(result.isError).toBe(true);
  });
});

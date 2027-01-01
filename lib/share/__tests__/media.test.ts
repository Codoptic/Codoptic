// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { snapshotOf } from '../owner';
import { cleanVideo } from '../clean';

const DESIGN = 'b9'.repeat(8);
const ffmpegHere = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
let state: string;

beforeEach(() => {
  state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-media-'));
  process.env.CODOPTIC_STATE_DIR = state;
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(state, { recursive: true, force: true });
});

/** Makes a real MP4 with a planted location and author, so the test reads the bytes that would leave the Mac. */
function plantedMp4(): Buffer {
  const file = path.join(state, 'planted.mp4');
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=duration=1:size=64x64:rate=5', '-metadata', 'location=+51.5074-0.1278/PLANTED-LOCATION', '-metadata', 'author=PLANTED-AUTHOR', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', file]);
  return readFileSync(file);
}

describe('video leaves without its details', () => {
  it.skipIf(!ffmpegHere)('a real MP4 with a planted location and author is remuxed without them', async () => {
    const raw = plantedMp4();
    expect(raw.toString('latin1')).toContain('PLANTED-LOCATION');
    const cleaned = await cleanVideo(raw);
    expect(cleaned).not.toBeNull();
    expect(cleaned!.bytes.toString('latin1')).not.toContain('PLANTED');
    expect(cleaned!.bytes.toString('latin1')).not.toContain('PLANTED-AUTHOR');
  });

  it.skipIf(!ffmpegHere)('a video in a board reaches the copy cleaned; an unreadable picture is reported by name', async () => {
    const assets = path.join(state, 'designs', DESIGN, 'assets');
    mkdirSync(assets, { recursive: true });
    writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
    writeFileSync(path.join(assets, 'clip.mp4'), plantedMp4());
    writeFileSync(path.join(assets, 'broken.bmp'), Buffer.from('PLANTED-NOT-READABLE'));
    const design = {
      format: 1, id: DESIGN, title: 'Plan', revision: 1, createdAt: 1, updatedAt: 1, pages: [], notes: [], tokens: [], tweaks: [], components: [], comments: [], states: {},
      assets: {
        v1: { file: 'clip.mp4', mime: 'video/mp4', name: 'clip.mp4', w: 64, h: 64 },
        p1: { file: 'broken.bmp', mime: 'image/bmp', name: 'Broken photo.bmp', w: 8, h: 8 },
      },
      boards: [{ id: 'bv', name: 'Video', page: 'p', kind: 'screen', x: 0, y: 0, w: 200, h: 200, root: { id: 'r', tag: 'div', style: {}, children: [
        { id: 'vid', tag: 'video', style: {}, attrs: { src: 'asset:v1' }, children: [] },
        { id: 'pic', tag: 'img', style: {}, attrs: { src: 'asset:p1', alt: 'Ok' }, children: [] },
      ] } }],
    };
    writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), JSON.stringify(design));
    const made = await snapshotOf(DESIGN, ['bv']);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    const text = JSON.stringify(made.snapshot);
    expect(text).toContain('data:video/mp4;base64');
    const b64 = /data:video\/mp4;base64,([A-Za-z0-9+/=]+)/.exec(text)![1]!;
    expect(Buffer.from(b64, 'base64').toString('latin1')).not.toContain('PLANTED');
    expect(text).not.toContain('PLANTED-NOT-READABLE');
    expect(made.leftOut).toEqual(['Broken photo.bmp']);
    expect(existsSync(path.join(assets, 'clip.mp4'))).toBe(true);
  });
});

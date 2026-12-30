// @vitest-environment node
/** The phone's picture route: the picture of its own run, read from that run's record; other runs, escapes, links and non-pictures are refused. */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/phone/code-space/pictures/[run]/[picture]/route';
import { recordRunPictures } from '../runPictures';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let root: string;
let project: string;
beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'phone-picture-'));
  project = path.join(root, 'project');
  mkdirSync(path.join(project, 'images'), { recursive: true });
  process.env.CODOPTIC_STATE_DIR = path.join(root, 'state');
  writeFileSync(path.join(project, 'images', 'my fox [v2] café.png'), PNG);
  writeFileSync(path.join(project, 'images', 'notes.png'), 'this is text, not a picture');
  writeFileSync(path.join(root, 'outside.png'), PNG);
  symlinkSync(path.join(root, 'outside.png'), path.join(project, 'images', 'link.png'));
});
afterEach(() => {
  delete process.env.CODOPTIC_STATE_DIR;
  rmSync(root, { recursive: true, force: true });
});

const get = (run: string, picture: string) => GET(new Request('http://x'), { params: Promise.resolve({ run, picture }) });

describe('the phone picture route', () => {
  it('serves the picture its own run saved, as a picture', async () => {
    const [id] = recordRunPictures('run-abc-123', project, ['images/my fox [v2] café.png']);
    const res = await get('run-abc-123', id!);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('refuses another run’s picture id, an id the run never saved, and a path in the id', async () => {
    const [id] = recordRunPictures('run-abc-123', project, ['images/my fox [v2] café.png']);
    expect((await get('run-other-456', id!)).status).toBe(404);
    expect((await get('run-abc-123', 'ffffffffffffffffffffffff')).status).toBe(404);
    expect((await get('run-abc-123', '..%2foutside.png')).status).toBe(404);
  });

  it('refuses a file outside the project, a link out of it, and a file that is not a picture', async () => {
    const [escape, link, text] = recordRunPictures('run-abc-123', project, ['../outside.png', 'images/link.png', 'images/notes.png']);
    expect((await get('run-abc-123', escape!)).status).toBe(404);
    expect((await get('run-abc-123', link!)).status).toBe(404);
    expect((await get('run-abc-123', text!)).status).toBe(404);
  });
});

// @vitest-environment node
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { jsPDF } from 'jspdf';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import { ToolExecutor, type CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { imageSize, parsePageRange } from '../tools/richRead';

// Parity build, rich reads (Claude Code reads images and PDFs; Codex has view_image): a PDF's text is read locally
// by page range, and an image is described without being sent anywhere.

let root: string;
const saved: Record<string, string | undefined> = {};
const KEYS = ['FREE_ROUTER_API_KEY', 'FREE_ROUTER_BASE_URL'];

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-rich-read-'));
  for (const key of KEYS) saved[key] = process.env[key];
  delete process.env.FREE_ROUTER_API_KEY;
});
afterEach(async () => {
  for (const key of KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await rm(root, { recursive: true, force: true });
});

function ctx(events: Array<[string, unknown]> = []): CodeAgentContext {
  return {
    root, runId: 'run-rr', projectId: 'p', sessionId: 's', autonomy: 'auto_safe_tools', emit: () => {},
    emitRuntime: async (type: string, payload: unknown) => void events.push([type, payload]),
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(),
    checkpoints: [], registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}
const read = (input: Record<string, unknown>, c = ctx()) => new ToolExecutor().execute({ id: 'r', name: 'read_file', input } as ToolCall, c);

function pdf(pages: string[]): Buffer {
  const doc = new jsPDF();
  pages.forEach((text, index) => {
    if (index) doc.addPage();
    if (text) doc.text(text, 10, 10);
  });
  return Buffer.from(doc.output('arraybuffer'));
}

function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

describe('image headers', () => {
  it('reads the size of PNG, GIF, JPEG and WebP files', () => {
    expect(imageSize(png(640, 480))).toEqual({ width: 640, height: 480 });
    const gif = Buffer.alloc(13);
    gif.write('GIF89a', 0, 'ascii');
    gif.writeUInt16LE(320, 6);
    gif.writeUInt16LE(200, 8);
    expect(imageSize(gif)).toEqual({ width: 320, height: 200 });
    // JPEG: SOI, an APP0 segment, then SOF0 holding height then width.
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00]), Buffer.from([0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0xe0, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00])]);
    expect(imageSize(jpeg)).toEqual({ width: 640, height: 480 });
    const webp = Buffer.alloc(30);
    webp.write('RIFF', 0, 'ascii');
    webp.write('WEBP', 8, 'ascii');
    webp.write('VP8X', 12, 'ascii');
    webp.writeUIntLE(799, 24, 3);
    webp.writeUIntLE(599, 27, 3);
    expect(imageSize(webp)).toEqual({ width: 800, height: 600 });
    expect(imageSize(Buffer.from('not an image at all, just text'))).toBeNull();
  });
});

describe('page ranges', () => {
  it('parses single pages, ranges and open ranges, and refuses what is out of bounds', () => {
    expect(parsePageRange(undefined, 30)).toEqual({ from: 1, to: 10, explicit: false });
    expect(parsePageRange(undefined, 4)).toEqual({ from: 1, to: 4, explicit: false });
    expect(parsePageRange('3', 30)).toEqual({ from: 3, to: 3, explicit: true });
    expect(parsePageRange('2-5', 30)).toEqual({ from: 2, to: 5, explicit: true });
    expect(parsePageRange(7, 30)).toEqual({ from: 7, to: 7, explicit: true });
    expect(parsePageRange('25-', 30)).toEqual({ from: 25, to: 30, explicit: true });
    expect(parsePageRange('28-99', 30)).toEqual({ from: 28, to: 30, explicit: true });
    for (const bad of ['0', '5-2', 'a-b', '31', '1-25']) expect('error' in parsePageRange(bad, 30), bad).toBe(true);
  });
});

describe('read_file on a PDF', () => {
  it('reads the text page by page, locally, and tells how to continue', async () => {
    const pages = Array.from({ length: 13 }, (_, index) => `Chapter ${index + 1} body text`);
    await writeFile(path.join(root, 'book.pdf'), pdf(pages));
    const first = await read({ path: 'book.pdf' });
    expect(first.isError).toBeFalsy();
    expect(first.content).toContain('# book.pdf: pages 1-10 of 13 (the first pages; pass pages to choose others)');
    expect(first.content).toContain('## Page 1\nChapter 1 body text');
    expect(first.content).toContain('## Page 10\nChapter 10 body text');
    expect(first.content).not.toContain('Chapter 11');
    expect(first.content).toContain('3 more pages: pass pages "11-13" to continue.');
    const rest = await read({ path: 'book.pdf', pages: '11-' });
    expect(rest.content).toContain('# book.pdf: pages 11-13 of 13');
    expect(rest.content).toContain('Chapter 13 body text');
    expect(rest.content).not.toContain('more page');
    const one = await read({ path: 'book.pdf', pages: '5' });
    expect(one.content).toContain('pages 5-5 of 13');
  });

  it('says so when a page has no text, and suggests OCR only when it is configured', async () => {
    await writeFile(path.join(root, 'scan.pdf'), pdf(['', '']));
    const noOcr = await read({ path: 'scan.pdf' });
    expect(noOcr.content).toContain('(no text on this page)');
    expect(noOcr.content).toMatch(/probably a scan\. OCR is not configured here\./);
    process.env.FREE_ROUTER_API_KEY = 'k';
    process.env.FREE_ROUTER_BASE_URL = 'https://freerouter.test/v1';
    const withOcr = await read({ path: 'scan.pdf' });
    expect(withOcr.content).toMatch(/ocr_document can read it \(it sends the file to an OCR service\)/);
  });

  it('refuses a bad range, a file that is not a PDF, a damaged PDF and a missing file, without throwing', async () => {
    await writeFile(path.join(root, 'a.pdf'), pdf(['one', 'two']));
    expect((await read({ path: 'a.pdf', pages: '9' })).content).toMatch(/has 2 pages; page 9 does not exist/);
    expect((await read({ path: 'a.pdf', pages: 'x' })).isError).toBe(true);
    await writeFile(path.join(root, 'fake.pdf'), 'just some text');
    expect((await read({ path: 'fake.pdf' })).content).toMatch(/is not a PDF/);
    await writeFile(path.join(root, 'broken.pdf'), Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(200, 7)]));
    const broken = await read({ path: 'broken.pdf' });
    expect(broken.isError).toBe(true);
    expect(broken.content).toMatch(/Could not read broken\.pdf as a PDF/);
    expect((await read({ path: 'missing.pdf' })).isError).toBe(true);
  });

  it('does not follow a link out of the project', async () => {
    const outside = await mkdtemp(path.join(os.tmpdir(), 'rich-outside-'));
    try {
      await writeFile(path.join(outside, 'secret.pdf'), pdf(['outside text']));
      await symlink(path.join(outside, 'secret.pdf'), path.join(root, 'link.pdf'));
      const result = await read({ path: 'link.pdf' });
      expect(result.isError).toBe(true);
      expect(result.content).not.toContain('outside text');
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('records the read', async () => {
    await writeFile(path.join(root, 'a.pdf'), pdf(['one']));
    const events: Array<[string, unknown]> = [];
    await read({ path: 'a.pdf' }, ctx(events));
    expect(events).toEqual([['file.read', { path: 'a.pdf' }]]);
  });
});

describe('read_file on an image', () => {
  it('describes it without sending it anywhere, and points at analyze_image only when a vision model exists', async () => {
    await mkdir(path.join(root, 'assets'));
    await writeFile(path.join(root, 'assets/shot.png'), png(1280, 720));
    const without = await read({ path: 'assets/shot.png' });
    expect(without.isError).toBeFalsy();
    expect(without.content).toContain('assets/shot.png is a PNG image, 1280 x 720 pixels, 33 bytes.');
    expect(without.content).toMatch(/none is configured here/);
    expect(without.content).not.toContain('analyze_image with path');
    process.env.FREE_ROUTER_API_KEY = 'k';
    process.env.FREE_ROUTER_BASE_URL = 'https://freerouter.test/v1';
    const withVision = await read({ path: 'assets/shot.png' });
    expect(withVision.content).toContain('analyze_image with path "assets/shot.png"');
    expect(withVision.content).toContain('sends the image to a vision model');
  });

  it('leaves SVG to be read as the text it is, and handles an unreadable header gracefully', async () => {
    await writeFile(path.join(root, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect((await read({ path: 'logo.svg' })).content).toContain('<svg xmlns=');
    await writeFile(path.join(root, 'odd.webp'), 'not really a webp');
    expect((await read({ path: 'odd.webp' })).content).toMatch(/^odd\.webp is a WebP image, 17 bytes\./);
  });
});

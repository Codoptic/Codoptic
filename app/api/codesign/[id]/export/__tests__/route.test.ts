import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyChange, createDesign, readDesign } from '@/lib/codesign/store';
import type { DesignOp } from '@/lib/codesign/types';
import { readZip } from '@/lib/codesign/export/zip';
import { POST } from '../route';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codesign-export-route-'));
  process.env.CODOPTIC_STATE_DIR = root;
}, 60_000);
afterAll(async () => {
  delete process.env.CODOPTIC_STATE_DIR;
  await rm(root, { recursive: true, force: true });
});

/** A design with a heading, a rounded card and a paragraph, saved in the test's own state folder. */
async function sampleDesign(title: string) {
  const made = await createDesign({ title, kind: 'screen' });
  const board = made.boards[0]!.id;
  const ops: DesignOp[] = [
    { op: 'insert', board, at: { parent: 'root' }, element: { id: 'title', tag: 'h1', style: { margin: '0', color: 'rgb(20, 20, 20)', 'font-size': '40px' }, children: [{ text: 'Hello design' }] } },
    { op: 'insert', board, at: { parent: 'root' }, element: { id: 'card', tag: 'div', style: { width: '200px', height: '100px', 'border-radius': '12px', 'background-color': 'rgb(190, 220, 255)' }, children: [] } },
    { op: 'insert', board, at: { parent: 'root' }, element: { id: 'body', tag: 'p', style: { margin: '0', color: 'rgb(60, 60, 60)' }, children: [{ text: 'Some body words' }] } },
  ];
  const result = await applyChange(made.id, { base: made.revision, by: 'person', ops, requestId: 'seed-export' });
  if (!('design' in result) && !('revision' in result)) throw new Error('seed failed');
  return { id: made.id, board };
}

function post(id: string, body: unknown, signal?: AbortSignal) {
  const req = new Request(`http://localhost/api/codesign/${id}/export`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  return POST(req, { params: Promise.resolve({ id }) });
}

const notesOf = (res: Response): string[] => JSON.parse(decodeURIComponent(res.headers.get('X-Export-Notes') ?? '[]'));

describe('the export route: refusals in plain words', () => {
  it('says there is no such design', async () => {
    const res = await post('0123456789abcdef', { format: 'pdf' });
    expect(res.status).toBe(404);
  });

  it('refuses a format it does not make, and names the ones it does', async () => {
    const made = await sampleDesign('Refused format');
    const res = await post(made.id, { format: 'gif' });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/Choose one of these formats: PDF/);
  });

  it('refuses a board the design does not have', async () => {
    const made = await sampleDesign('Refused board');
    const res = await post(made.id, { format: 'png', boards: ['nope'] });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe('There is no board "nope" in this design.');
  });

  it('refuses extra fields it does not expect', async () => {
    const made = await sampleDesign('Extra field');
    expect((await post(made.id, { format: 'pdf', path: '/etc' })).status).toBe(400);
  });
});

describe('the export route: files', () => {
  it('makes a PDF with the design title in its file name', async () => {
    const made = await sampleDesign('Quarterly plan');
    const res = await post(made.id, { format: 'pdf' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toContain("filename*=UTF-8''Quarterly%20plan.pdf");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.subarray(0, 5).toString('latin1')).toBe('%PDF-');
  }, 120_000);

  it('makes a 1x and a 2x PNG at the board size', async () => {
    const made = await sampleDesign('Picture');
    const one = Buffer.from(await (await post(made.id, { format: 'png', boards: [made.board] })).arrayBuffer());
    expect(one.subarray(1, 4).toString('latin1')).toBe('PNG');
    const two = await post(made.id, { format: 'png2x', boards: [made.board] });
    expect(two.status).toBe(200);
    const twoBytes = Buffer.from(await two.arrayBuffer());
    expect(twoBytes.readUInt32BE(16)).toBe(one.readUInt32BE(16) * 2);
  }, 120_000);

  it('puts several pictures in one ZIP, with names that do not clash', async () => {
    const made = await sampleDesign('Two boards');
    const res = await post(made.id, { format: 'png', boards: [made.board, made.board] });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    const names = readZip(Buffer.from(await res.arrayBuffer())).map((f) => f.name);
    expect(names).toEqual(['Two boards - Screen 1.png', 'Two boards - Screen 1 (2).png']);
  }, 120_000);

  it('makes one ZIP of PDFs when the boards are different sizes, and says why', async () => {
    const made = await sampleDesign('Two sizes');
    const before = (await readDesign(made.id))!;
    const extra = { id: 'wide', name: 'Wide', page: before.pages[0]!.id, kind: 'screen', x: 600, y: 0, w: 900, h: 500, root: { id: 'wide-root', tag: 'div', style: {}, children: [{ text: 'Wide board' }] } };
    const added = await applyChange(made.id, { base: before.revision, by: 'person', ops: [{ op: 'board.add', board: extra as never }], requestId: 'seed-two-sizes' });
    expect(added).toMatchObject({ ok: true });
    const res = await post(made.id, { format: 'pdf' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    const files = readZip(Buffer.from(await res.arrayBuffer()));
    expect(files).toHaveLength(2);
    expect(files.every((f) => f.bytes.subarray(0, 5).toString('latin1') === '%PDF-')).toBe(true);
    expect(files.map((f) => f.name)).toEqual(['Two sizes - Screen 1.pdf', 'Two sizes - Wide.pdf']);
    expect(notesOf(res)).toEqual(['The boards are in Two sizes, so each size is a separate PDF inside one ZIP file.']);
  }, 120_000);

  it('makes a PowerPoint and says plainly what it kept as a picture', async () => {
    const made = await sampleDesign('Deck');
    const res = await post(made.id, { format: 'pptx' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('presentationml');
    expect(Buffer.from(await res.arrayBuffer()).subarray(0, 2).toString('latin1')).toBe('PK');
    expect(notesOf(res)).toEqual(['One rounded shape was kept as a picture, so it is not editable in PowerPoint.']);
  }, 120_000);

  it('says when a PowerPoint has boards of different sizes', async () => {
    const made = await sampleDesign('Mixed deck');
    const before = (await readDesign(made.id))!;
    await applyChange(made.id, { base: before.revision, by: 'person', ops: [{ op: 'board.add', board: { id: 'wide2', name: 'Wide', page: before.pages[0]!.id, kind: 'screen', x: 600, y: 0, w: 900, h: 500, root: { id: 'wide2-root', tag: 'div', style: {}, children: [] } } as never }], requestId: 'seed-mixed-deck' });
    const res = await post(made.id, { format: 'pptx' });
    // One PowerPoint per size, inside one ZIP, and the note says so before the file is read.
    expect(res.headers.get('content-type')).toContain('application/zip');
    expect(notesOf(res)[0]).toMatch(/^These boards are in Two sizes\. PowerPoint keeps one slide size per file/);
  }, 120_000);

  it('makes a web page with no script and no outside address', async () => {
    const made = await sampleDesign('Page');
    const res = await post(made.id, { format: 'html' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    const html = await res.text();
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain('Hello design');
  });
});

describe('the export route: Word and SVG', () => {
  it('sends a Word file that holds the words, and names the look', async () => {
    const made = await sampleDesign('Word route');
    const res = await post(made.id, { format: 'docx' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('wordprocessingml');
    expect(res.headers.get('content-disposition')).toContain('Word route.docx');
    const xml = readZip(Buffer.from(await res.arrayBuffer())).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
    expect(xml).toContain('Hello design');
    expect(xml).toContain('Some body words');
    expect(notesOf(res).join(' ')).toContain('nearest look');
  }, 60_000);

  it('sends one SVG for one board, with its words as text', async () => {
    const made = await sampleDesign('SVG route');
    const res = await post(made.id, { format: 'svg', boards: [made.board] });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('image/svg+xml');
    const svg = await res.text();
    expect(svg).toContain('>Hello design</text>');
    expect(svg).not.toContain('foreignObject');
  }, 60_000);

  it('says the presses do not play first, for the web page', async () => {
    const made = await sampleDesign('HTML note');
    const res = await post(made.id, { format: 'html' });
    expect(res.status).toBe(200);
    expect(notesOf(res)[0]).toMatch(/^Presses do not play in the HTML file/);
  });
});

describe('the export route: a stopped export leaves nothing behind', () => {
  // Every file a stopped export could leave: the design's own folder and the system's temporary folder, where the drawn checks work.
  const snapshot = async () => {
    const { readdir } = await import('node:fs/promises');
    const list = async (dir: string): Promise<string[]> => {
      const names = await readdir(dir, { recursive: true }).catch(() => [] as string[]);
      return names.map(String).sort();
    };
    return { state: await list(root), temp: (await list(os.tmpdir())).filter((n) => n.startsWith('codoptic-draw-')) };
  };

  it('a request cancelled before the file is made sends no file and leaves no scratch folder', async () => {
    const made = await sampleDesign('Stopped export');
    const before = await snapshot();
    const controller = new AbortController();
    controller.abort();
    const res = await post(made.id, { format: 'pptx' }, controller.signal);
    expect(res.status).toBe(499);
    expect(res.headers.get('content-disposition')).toBeNull();
    const after = await snapshot();
    expect(after.state).toEqual(before.state);
    expect(after.temp).toEqual(before.temp);
  }, 60_000);

  it('a request cancelled while the PowerPoint is being made leaves no file and no scratch folder', async () => {
    const made = await sampleDesign('Stopped mid export');
    const before = await snapshot();
    const controller = new AbortController();
    const pending = post(made.id, { format: 'pptx' }, controller.signal);
    setTimeout(() => controller.abort(), 20);
    const res = await pending;
    // Either the cancel won and no file was sent, or the file was finished first and sent whole; never a part of one.
    expect([200, 499]).toContain(res.status);
    if (res.status === 200) expect(res.headers.get('content-type')).toContain('presentationml');
    const after = await snapshot();
    expect(after.state).toEqual(before.state);
    expect(after.temp).toEqual(before.temp);
  }, 120_000);
});

import { mkdtemp, readdir, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { downloadFile, partOf, sniffType, safeName, DOWNLOAD_MAX_BYTES, type Fetcher } from '../download/getFile';
import { downloadTools } from '../tools/download';
import { madeFileMark } from '../store';
import { useStateDir } from './adversary-harness';

useStateDir();

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'tic-download-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

const PDF = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(300, 0x41)]);
const ROOM = () => Promise.resolve(10 * 1024 * 1024 * 1024);

/** A fake server: each request is answered from the list, and each request is recorded. */
function server(replies: Array<(init: RequestInit, url: string) => Response>) {
  const asked: Array<{ url: string; headers: Record<string, string> }> = [];
  const get: Fetcher = async (url, init) => {
    asked.push({ url, headers: (init.headers ?? {}) as Record<string, string> });
    const reply = replies.shift();
    if (!reply) throw new Error('no more replies');
    return reply(init, url);
  };
  return { get, asked };
}

const fileReply = (body: Buffer, status = 200, headers: Record<string, string> = {}) =>
  () => new Response(new Uint8Array(body), { status, headers: { 'content-length': String(body.length), ...headers } });

describe('get_file: what is kept, by its bytes', () => {
  it('keeps a PDF in the download folder, as bytes that are never made runnable', async () => {
    const { get } = server([fileReply(PDF)]);
    const outcome = await downloadFile({ url: 'https://files.example/report', name: 'report.pdf', root }, { get, freeBytes: ROOM });
    expect(outcome).toMatchObject({ ok: true, file: 'downloads/report.pdf', type: 'PDF', resumed: false });
    expect(await readFile(path.join(root, 'downloads', 'report.pdf'))).toEqual(PDF);
    expect((await stat(path.join(root, 'downloads', 'report.pdf'))).mode & 0o111).toBe(0);
  });

  it('refuses a program or script by its bytes, whatever its name', async () => {
    const windows = server([fileReply(Buffer.from('MZ\x90\x00 rest of a program'))]);
    expect(await downloadFile({ url: 'https://files.example/a', name: 'report.pdf', root }, { get: windows.get, freeBytes: ROOM })).toMatchObject({ ok: false });
    const script = server([fileReply(Buffer.from('#!/bin/sh\necho hi\n'))]);
    expect(await downloadFile({ url: 'https://files.example/b', name: 'notes.txt', root }, { get: script.get, freeBytes: ROOM })).toMatchObject({ ok: false, why: expect.stringMatching(/script/) });
    const unknown = server([fileReply(Buffer.from([0x00, 0x01, 0x02, 0xff]))]);
    expect(await downloadFile({ url: 'https://files.example/c', name: 'data.dat', root }, { get: unknown.get, freeBytes: ROOM })).toMatchObject({ ok: false });
    await expect(stat(path.join(root, 'downloads', 'notes.txt'))).rejects.toThrow();
    expect((await readdir(path.join(root, 'downloads'))).filter((name) => name.endsWith('.part'))).toEqual([]);
  });

  it('refuses programs by their name even when the bytes look like a picture', async () => {
    const png = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(40)]);
    const { get } = server([fileReply(png)]);
    expect(await downloadFile({ url: 'https://files.example/x', name: 'setup.exe', root }, { get, freeBytes: ROOM })).toMatchObject({ ok: false });
    expect(sniffType(png, 'picture.png')).toEqual({ type: 'PNG picture' });
    expect(sniffType(Buffer.from('MZ'), 'x.pdf')).toMatchObject({ refuse: expect.any(String) });
  });

  it('takes only plain file names', () => {
    expect(safeName('../../etc/passwd')).toBe('passwd');
    expect(safeName('.hidden')).toBeUndefined();
    expect(safeName('a.pdf.part')).toBeUndefined();
    expect(safeName('report 2026 (final).pdf')).toBe('report 2026 (final).pdf');
  });

  it('keeps a second file of the same name beside the first', async () => {
    await mkdir(path.join(root, 'downloads'), { recursive: true });
    await writeFile(path.join(root, 'downloads', 'report.pdf'), 'older');
    const { get } = server([fileReply(PDF)]);
    const outcome = await downloadFile({ url: 'https://files.example/r', name: 'report.pdf', root }, { get, freeBytes: ROOM });
    expect(outcome).toMatchObject({ ok: true, file: 'downloads/report (2).pdf' });
    expect(await readFile(path.join(root, 'downloads', 'report.pdf'), 'utf8')).toBe('older');
  });
});

describe('get_file: the address and the size', () => {
  it('refuses an address that is not public, and a redirect to one', async () => {
    const { get, asked } = server([() => new Response(null, { status: 302, headers: { location: 'http://127.0.0.1:8080/secret' } })]);
    const outcome = await downloadFile({ url: 'https://files.example/go', name: 'x.pdf', root }, { get, freeBytes: ROOM });
    expect(outcome.ok).toBe(false);
    expect(asked.map((item) => item.url)).toEqual(['https://files.example/go']);
    expect(await downloadFile({ url: 'http://localhost/x.pdf', name: 'x.pdf', root }, { get, freeBytes: ROOM })).toMatchObject({ ok: false });
  });

  it('follows a redirect to another public address, checking it first', async () => {
    const { get, asked } = server([
      () => new Response(null, { status: 301, headers: { location: 'https://cdn.example/real.pdf' } }),
      fileReply(PDF),
    ]);
    const outcome = await downloadFile({ url: 'https://files.example/short', name: 'real.pdf', root }, { get, freeBytes: ROOM });
    expect(outcome).toMatchObject({ ok: true });
    expect(asked.map((item) => item.url)).toEqual(['https://files.example/short', 'https://cdn.example/real.pdf']);
  });

  it('refuses a file over two gigabytes before any of it is written', async () => {
    const { get } = server([() => new Response(null, { status: 200, headers: { 'content-length': String(DOWNLOAD_MAX_BYTES + 1) } })]);
    expect(await downloadFile({ url: 'https://files.example/big', name: 'big.zip', root }, { get, freeBytes: ROOM })).toMatchObject({ ok: false, why: expect.stringMatching(/2 GB/) });
    expect((await readdir(path.join(root, 'downloads')).catch(() => [])).filter((name) => name.endsWith('.part'))).toEqual([]);
  });

  it('refuses when the disk has no room for it', async () => {
    const { get } = server([fileReply(PDF)]);
    expect(await downloadFile({ url: 'https://files.example/r', name: 'r.pdf', root }, { get, freeBytes: () => Promise.resolve(1000) })).toMatchObject({ ok: false, why: expect.stringMatching(/free space/) });
  });

  it('says so when the site does not give the file', async () => {
    const { get } = server([() => new Response('gone', { status: 404 })]);
    expect(await downloadFile({ url: 'https://files.example/gone', name: 'x.pdf', root }, { get, freeBytes: ROOM })).toMatchObject({ ok: false, why: expect.stringMatching(/404/) });
  });
});

describe('get_file: restart, resume, stop and two at once', () => {
  it('resumes a partial file after a break, asking only for the rest', async () => {
    await mkdir(path.join(root, 'downloads'), { recursive: true });
    await writeFile(partOf(path.join(root, 'downloads', 'big.pdf'), 'https://files.example/big'), PDF.subarray(0, 100));
    const rest = PDF.subarray(100);
    const { get, asked } = server([() => new Response(new Uint8Array(rest), { status: 206, headers: { 'content-range': `bytes 100-${PDF.length - 1}/${PDF.length}` } })]);
    const outcome = await downloadFile({ url: 'https://files.example/big', name: 'big.pdf', root }, { get, freeBytes: ROOM });
    expect(outcome).toMatchObject({ ok: true, resumed: true, bytes: PDF.length });
    expect(asked[0]!.headers.range).toBe('bytes=100-');
    expect(await readFile(path.join(root, 'downloads', 'big.pdf'))).toEqual(PDF);
  });

  it('never joins a part from one address to a file from another', async () => {
    await mkdir(path.join(root, 'downloads'), { recursive: true });
    await writeFile(partOf(path.join(root, 'downloads', 'big.pdf'), 'https://files.example/first'), PDF.subarray(0, 100));
    const { get, asked } = server([fileReply(PDF)]);
    expect(await downloadFile({ url: 'https://files.example/second', name: 'big.pdf', root }, { get, freeBytes: ROOM })).toMatchObject({ ok: true, resumed: false, bytes: PDF.length });
    expect(asked[0]!.headers.range).toBeUndefined();
  });

  it('keeps the part when Stop is pressed, so the next try resumes it', async () => {
    const controller = new AbortController();
    controller.abort();
    const { get } = server([fileReply(PDF)]);
    const outcome = await downloadFile({ url: 'https://files.example/s', name: 'stop.pdf', root, signal: controller.signal }, { get, freeBytes: ROOM });
    expect(outcome).toMatchObject({ ok: false, stopped: true });
    await expect(stat(path.join(root, 'downloads', 'stop.pdf'))).rejects.toThrow();
  });

  it('refuses a second download of the same file while the first is running', async () => {
    let finish: () => void = () => undefined;
    const slow = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(PDF.subarray(0, 10)); finish = () => { controller.enqueue(PDF.subarray(10)); controller.close(); }; } });
    const { get } = server([() => new Response(slow, { status: 200 })]);
    const first = downloadFile({ url: 'https://files.example/one', name: 'same.pdf', root }, { get, freeBytes: ROOM });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(await downloadFile({ url: 'https://files.example/two', name: 'same.pdf', root }, { get, freeBytes: ROOM })).toMatchObject({ ok: false, why: expect.stringMatching(/already/) });
    finish();
    expect(await first).toMatchObject({ ok: true });
  });
});

describe('get_file: the tool', () => {
  it('is a reach, the same judgement as opening a page, and its file is marked as from outside', async () => {
    const { get } = server([fileReply(PDF)]);
    const tool = downloadTools({ folder: root, get, freeBytes: ROOM })[0]!;
    expect(tool.spec.name).toBe('get_file');
    expect(tool.describe({ url: 'https://files.example/r.pdf', name: 'r.pdf' })).toMatchObject({ kind: 'reach', target: 'https://files.example/r.pdf' });
    const outcome = await tool.run({ url: 'https://files.example/r.pdf', name: 'r.pdf' }, { ticId: 'tic_dl', via: 'mac' });
    expect(outcome).toMatchObject({ untrusted: true });
    expect(outcome.text).toMatch(/Downloaded downloads\/r\.pdf/);
    expect(await madeFileMark('tic_dl', path.join(root, 'downloads', 'r.pdf'))).toMatchObject({ outside: true, private: false });
  });
});

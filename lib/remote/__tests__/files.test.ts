// @vitest-environment node
import { mkdtempSync, mkdirSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({ root: '', change: new Map<string, { deleted?: boolean }>(), waiting: false, live: false, record: null as null | { projectRoot: string } }));
vi.mock('@/lib/code-space/runtime/runIndex', () => ({ readRunRecord: async () => m.record }));
vi.mock('../changes', () => ({ changesOf: async () => ({ files: m.change, waiting: m.waiting }) }));
vi.mock('../inbox', () => ({ isLive: () => m.live }));

const { contentTypeOf, dispositionOf, FILE_MAX_BYTES, runFile } = await import('../files');

describe('files a run made, sent to the phone', () => {
  beforeEach(() => {
    m.root = mkdtempSync(path.join(os.tmpdir(), 'codoptic-files-'));
    m.record = { projectRoot: m.root };
    m.change = new Map();
    m.waiting = false;
    m.live = false;
    writeFileSync(path.join(m.root, 'chart.png'), 'png-bytes');
    writeFileSync(path.join(m.root, 'notes.md'), '# Notes');
    writeFileSync(path.join(m.root, 'page.html'), '<script>alert(1)</script>');
    writeFileSync(path.join(m.root, 'report.pdf'), '%PDF-1.4');
    writeFileSync(path.join(m.root, '.env'), 'TOKEN=abc');
    mkdirSync(path.join(m.root, 'docs'));
    writeFileSync(path.join(m.root, 'docs', 'a.txt'), 'hello');
    for (const name of ['chart.png', 'notes.md', 'page.html', 'report.pdf', '.env', 'docs/a.txt']) m.change.set(name, {});
  });

  it('sends a picture to show, and text, PDF and other files only as downloads with a safe type', async () => {
    expect(await runFile('r', 'chart.png')).toMatchObject({ ok: true, name: 'chart.png', type: 'image/png', inline: true });
    expect(await runFile('r', 'report.pdf')).toMatchObject({ ok: true, type: 'application/pdf', inline: false });
    // HTML is sent as plain text, so it cannot run in the phone's own page.
    expect(await runFile('r', 'page.html')).toMatchObject({ ok: true, type: 'text/plain; charset=utf-8', inline: false });
    expect(await runFile('r', 'docs/a.txt')).toMatchObject({ ok: true, name: 'a.txt' });
  });

  it('refuses a file the run did not change, even one that is in the project', async () => {
    writeFileSync(path.join(m.root, 'other.txt'), 'x');
    expect(await runFile('r', 'other.txt')).toMatchObject({ ok: false, status: 404 });
  });

  it('refuses a file the run deleted, an absolute path, and a path that climbs out of the project', async () => {
    m.change.set('chart.png', { deleted: true });
    expect(await runFile('r', 'chart.png')).toMatchObject({ ok: false, status: 404 });
    expect(await runFile('r', path.join(m.root, 'chart.png'))).toMatchObject({ ok: false, status: 400 });
    m.change.set('../outside.txt', {});
    expect(await runFile('r', '../outside.txt')).toMatchObject({ ok: false });
  });

  it('never sends a secret file, even when the run changed it', async () => {
    expect(await runFile('r', '.env')).toMatchObject({ ok: false, status: 403 });
  });

  it('refuses a link that leads out of the project, whatever the run recorded', async () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), 'codoptic-outside-'));
    writeFileSync(path.join(outside, 'secret-notes.txt'), 'not yours');
    symlinkSync(path.join(outside, 'secret-notes.txt'), path.join(m.root, 'link.txt'));
    m.change.set('link.txt', {});
    expect(await runFile('r', 'link.txt')).toMatchObject({ ok: false, status: 403 });
  });

  it('refuses a file over 25 MB', async () => {
    truncateSync(path.join(m.root, 'chart.png'), FILE_MAX_BYTES + 1);
    expect(await runFile('r', 'chart.png')).toMatchObject({ ok: false, status: 413 });
  });

  it('refuses while the agent is still working or the changes are not written yet', async () => {
    m.live = true;
    expect(await runFile('r', 'chart.png')).toMatchObject({ ok: false, status: 409 });
    m.live = false;
    m.waiting = true;
    expect(await runFile('r', 'chart.png')).toMatchObject({ ok: false, status: 409 });
  });

  it('gives an unknown type the octet-stream download type and a plain ASCII-safe attachment name', () => {
    expect(contentTypeOf('data.bin')).toEqual({ type: 'application/octet-stream', inline: false, viewable: null });
    expect(dispositionOf('my "plan".pdf', false)).toBe(`attachment; filename="my _plan_.pdf"; filename*=UTF-8''my%20%22plan%22.pdf`);
    expect(dispositionOf('chart.png', true).startsWith('inline;')).toBe(true);
  });
});

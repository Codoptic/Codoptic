import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runMakeDocument } from '../tool';

const MIME_DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const plan = {
  kind: 'report',
  title: 'Invented notes',
  theme: 'editorial',
  pages: [
    { title: 'One', blocks: [{ type: 'text', text: 'First page of invented notes.' }] },
    { title: 'Two', blocks: [{ type: 'text', text: 'Second page.' }] },
  ],
};

describe('make_document', () => {
  it('creates a file and returns it in files with its mime type', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'create', name: 'Notes', document: plan }, folder, async () => undefined);
    expect(out.failed).toBeFalsy();
    const file = out.files?.[0];
    expect(out.files).toHaveLength(1);
    expect(file?.name).toBe('Notes.docx');
    expect(file?.mime).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect((await readFile(file?.path ?? '')).length).toBeGreaterThan(1000);
  });

  it('gives a clear reason when the document is wrong', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'create', name: 'Bad', document: { kind: 'report', title: 'x', theme: 'plain', pages: [] } }, folder);
    expect(out.failed).toBe(true);
    expect(out.text).toMatch(/at least one page/);
    expect(out.files).toBeUndefined();
  });

  it('changes one page of an earlier file and keeps the first file', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    await runMakeDocument({ action: 'create', name: 'Notes', document: plan }, folder, async () => undefined);
    const out = await runMakeDocument({ action: 'change', name: 'Notes.docx', page: 2, replacement: { title: 'Two again', blocks: [{ type: 'text', text: 'Changed.' }] } }, folder);
    expect(out.failed).toBeFalsy();
    expect(out.files?.[0]?.name).toBe('Notes changed.docx');
  });

  it('refuses to change a file that was never made here', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'change', name: '../secret.docx', page: 1, replacement: { blocks: [] } }, folder);
    expect(out.failed).toBe(true);
  });

  it('checks without writing anything', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'check', document: plan }, folder);
    expect(out.failed).toBeFalsy();
    expect(out.text).toMatch(/Nothing was saved/);
    expect(out.files).toBeUndefined();
  });

  it('attaches a picture of page one with the file when one can be drawn', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'mdoc-'));
    const out = await runMakeDocument({ action: 'create', name: 'Notes', document: plan }, folder, async () => '/fake/page-01.png');
    expect(out.files?.map((f) => f.mime)).toEqual([MIME_DOCX, 'image/png']);
    expect(out.text).toMatch(/picture of page 1 is attached/);
  });
});

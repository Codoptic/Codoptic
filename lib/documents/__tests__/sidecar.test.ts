import { describe, expect, it, beforeAll } from 'vitest';
import { mkdtemp, readdir, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDocument, changePage } from '../index';
import { sidecarPath } from '../sidecar';

beforeAll(async () => {
  process.env.CODOPTIC_DOCUMENT_STATE = await mkdtemp(path.join(os.tmpdir(), 'doc-state-'));
});

describe('the folder a person chose holds only the document', () => {
  it('writes no model or look files beside the document, and changes a page from the state folder', async () => {
    const folder = await mkdtemp(path.join(os.tmpdir(), 'chosen-'));
    const doc = { kind: 'report', title: 'Plan', theme: 'plain', pages: [
      { title: 'One', blocks: [{ type: 'text', text: 'First words.' }] },
      { title: 'Two', newPage: true, blocks: [{ type: 'text', text: 'Second words.' }] },
    ] };
    const made = await createDocument(doc, folder, 'Plan');
    expect(made.ok).toBe(true);
    expect(await readdir(folder)).toEqual(['Plan.docx']);
    const changed = await changePage(made.path!, 2, { title: 'Two', blocks: [{ type: 'text', text: 'Changed words.' }] });
    expect(changed.ok, JSON.stringify(changed.errors)).toBe(true);
    expect(await readdir(folder)).toEqual(expect.arrayContaining(['Plan.docx']));
    expect((await readdir(folder)).filter((f) => f.endsWith('.json'))).toEqual([]);
    expect(sidecarPath(made.path!, 'model')).not.toContain(folder);
  }, 120_000);
});

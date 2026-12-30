import { describe, expect, it, beforeAll, afterEach } from 'vitest';
import { mkdtemp, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDocument, changePage } from '../index';
import { sidecarPath, stateRoot } from '../sidecar';

const savedState = process.env.CODOPTIC_STATE_DIR;
afterEach(() => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
});

describe('where the document state lives', () => {
  it('keeps it in a documents folder under CODOPTIC_STATE_DIR, like the rest of the app', () => {
    process.env.CODOPTIC_STATE_DIR = '/tmp/state-for-test';
    expect(stateRoot()).toBe(path.join('/tmp/state-for-test', 'documents'));
  });

  it('refuses to pick the real home folder when no state folder is set under test (the error names the variable)', () => {
    delete process.env.CODOPTIC_STATE_DIR;
    expect(() => stateRoot()).toThrow(/CODOPTIC_STATE_DIR/);
  });
});

beforeAll(() => {
  // The test setup points CODOPTIC_STATE_DIR at a temporary folder; this test relies on it.
  expect(process.env.CODOPTIC_STATE_DIR).toBeTruthy();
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
    expect(sidecarPath(made.path!, 'model')).toContain(path.join(process.env.CODOPTIC_STATE_DIR!, 'documents'));
  }, 120_000);
});

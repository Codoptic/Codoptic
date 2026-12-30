import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { makeDocumentTicTool } from '../ticTool';
import { readState } from '@/lib/tic/store';
import { makeFile, tempDir } from './fixtures';

const TIC = 'tic-privacy-test';
const SPEC = { action: 'create', name: 'Made by Tic', document: { kind: 'report', title: 'Made by Tic', theme: 'plain', pages: [{ title: 'One', blocks: [{ type: 'text', text: 'Invented text.' }] }] } };

describe('a Tic file keeps the mark of the conversation it was made in', () => {
  let folder = '';
  let state = '';
  beforeEach(async () => {
    folder = await tempDir();
    state = await tempDir();
    process.env.CODOPTIC_STATE_DIR = state;
  });
  afterEach(() => {
    delete process.env.CODOPTIC_STATE_DIR;
  });

  it('a file made in a conversation that was not private reads back without making it private', async () => {
    const tool = makeDocumentTicTool(folder);
    const made = await tool.run(SPEC, { ticId: TIC, via: 'app', private: false } as never);
    expect(made.failed).toBeFalsy();
    const read = await tool.run({ action: 'read', path: 'Made by Tic.docx' }, { ticId: TIC, via: 'app', private: false } as never);
    expect(read.private).toBe(false);
    expect(read.untrusted).toBe(true);
    expect(read.text).toContain('Invented text.');
  });

  it('a file made in a private conversation stays private when it is read back', async () => {
    const tool = makeDocumentTicTool(folder);
    await tool.run(SPEC, { ticId: TIC, via: 'app', private: true } as never);
    const read = await tool.run({ action: 'read', path: 'Made by Tic.docx' }, { ticId: TIC, via: 'app', private: false } as never);
    expect(read.private).toBe(true);
  });

  it('a file the person made, which Tic did not make, is private when read', async () => {
    const tool = makeDocumentTicTool(folder);
    await tool.run(SPEC, { ticId: TIC, via: 'app', private: false } as never);
    await makeFile('report', 'Their own', folder);
    const outside = await tool.run({ action: 'read', path: 'Their own.docx' }, { ticId: TIC, via: 'app', private: false } as never);
    expect(outside.failed).toBeFalsy();
    expect(outside.private).toBe(true);
  });

  it('an edit of a file made in a non-private conversation keeps that mark for its copy', async () => {
    const tool = makeDocumentTicTool(folder);
    await tool.run(SPEC, { ticId: TIC, via: 'app', private: false } as never);
    const edit = await tool.run({ action: 'edit', path: 'Made by Tic.docx', ops: [{ op: 'set_text', at: 'p1', text: 'Changed.' }] }, { ticId: TIC, via: 'app', private: false } as never);
    expect(edit.failed).toBeFalsy();
    const read = await tool.run({ action: 'read', path: 'Made by Tic edited.docx' }, { ticId: TIC, via: 'app', private: false } as never);
    expect(read.private).toBe(false);
    expect((await readState(TIC)).madeFiles).toBeDefined();
  });
});

describe('the record of made files stays small', () => {
  let folder = '';
  let state = '';
  beforeEach(async () => {
    folder = await tempDir();
    state = await tempDir();
    process.env.CODOPTIC_STATE_DIR = state;
  });
  afterEach(() => {
    delete process.env.CODOPTIC_STATE_DIR;
  });

  it('drops entries whose file is gone and keeps at most 500 entries', async () => {
    const { updateState } = await import('@/lib/tic/store');
    const gone: Record<string, { private: boolean }> = {};
    for (let i = 0; i < 600; i += 1) gone[path.join(folder, `gone ${i}.docx`)] = { private: false };
    await updateState(TIC, (s) => {
      s.madeFiles = gone;
    });
    const tool = makeDocumentTicTool(folder);
    const made = await tool.run(SPEC, { ticId: TIC, via: 'app', private: false } as never);
    expect(made.failed).toBeFalsy();
    const kept = Object.keys((await readState(TIC)).madeFiles ?? {});
    expect(kept.length).toBeLessThanOrEqual(500);
    expect(kept.some((p) => p.includes('gone '))).toBe(false);
    expect(kept.some((p) => p.endsWith('Made by Tic.docx'))).toBe(true);
  });
});

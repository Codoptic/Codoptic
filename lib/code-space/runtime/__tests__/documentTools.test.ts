import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createDefaultToolRegistry } from '../toolRegistry';
import { runMakeDocumentCode, runReadDocument } from '../tools/documentTools';
import { makeFile, tempDir } from '@/lib/documents/__tests__/fixtures';

function fakeContext(root: string) {
  const events: string[] = [];
  return {
    root,
    ledger: new Map<string, { beforeContent: string; afterContent: string; deleted: boolean; existedBefore: boolean; sha256?: string }>(),
    emitRuntime: async (type: string, detail: { path: string }) => {
      events.push(`${type}:${detail.path}`);
    },
    events,
  };
}

describe('Code Space document tools', () => {
  it('registers read_document as read-only and make_document as needing approval', () => {
    const registry = createDefaultToolRegistry();
    expect(registry.get('read_document')?.permission).toBe('auto');
    expect(registry.get('read_document')?.riskLevel).toBe('safe');
    expect(registry.get('make_document')?.permission).toBe('approval_required');
  });

  it('reads a document in the workspace and frames its text as data', async () => {
    const root = await tempDir();
    await makeFile('report', 'Workspace brief', root);
    const ctx = fakeContext(root);
    const out = await runReadDocument({ name: 'read_document', input: { path: 'Workspace brief.docx' } } as never, ctx as never);
    expect(out.isError).toBeFalsy();
    expect(out.content).toMatch(/<document note="/);
    expect(out.content).toContain('The first paragraph of invented notes.');
  });

  it('refuses a document path outside the workspace', async () => {
    const root = await tempDir();
    const out = await runReadDocument({ name: 'read_document', input: { path: '../elsewhere.docx' } } as never, fakeContext(root) as never);
    expect(out.isError).toBe(true);
  });

  it('makes a file as a new file, records it so undo removes it, and reports it', async () => {
    const root = await tempDir();
    const ctx = fakeContext(root);
    const out = await runMakeDocumentCode({ name: 'make_document', input: { action: 'create', name: 'Made here', document: { kind: 'report', title: 'Made here', theme: 'plain', pages: [{ title: 'One', blocks: [{ type: 'text', text: 'Invented text.' }] }] } } } as never, ctx as never);
    expect(out.isError).toBeFalsy();
    expect(out.content).toMatch(/Made Made here\.docx/);
    expect(ctx.ledger.get('Made here.docx')).toMatchObject({ beforeContent: '', afterContent: '', deleted: false, existedBefore: false });
    expect(ctx.ledger.get('Made here.docx')?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(ctx.events).toEqual(['file.created:Made here.docx']);
    expect((await readFile(path.join(root, 'Made here.docx'))).length).toBeGreaterThan(1000);
  });

  it('edits a copy, leaves the original, and records only the new file', async () => {
    const root = await tempDir();
    const original = await makeFile('sheet', 'Budget copy', root);
    const before = await readFile(original);
    const ctx = fakeContext(root);
    const out = await runMakeDocumentCode({ name: 'make_document', input: { action: 'edit', path: 'Budget copy.xlsx', ops: [{ op: 'set_cell', sheet: 'Budget', ref: 'B2', value: 50 }] } } as never, ctx as never);
    expect(out.isError).toBeFalsy();
    expect((await readFile(original)).equals(before)).toBe(true);
    expect([...ctx.ledger.keys()]).toEqual(['Budget copy edited.xlsx']);
  });

  it('will not read a document through make_document', async () => {
    const root = await tempDir();
    const out = await runMakeDocumentCode({ name: 'make_document', input: { action: 'read', path: 'x.docx' } } as never, fakeContext(root) as never);
    expect(out.isError).toBe(true);
    expect(out.content).toMatch(/read_document/);
  });
});

import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { revertPendingChanges } from '../run/validationPhase';
import { runMakeDocumentCode } from '../tools/documentTools';
import { makeFile, tempDir } from '@/lib/documents/__tests__/fixtures';
import { writeBytes } from '@/lib/documents/__tests__/fixtures';
import { docxWithBody, SPLIT_PARAGRAPH } from '@/lib/documents/__tests__/editFixtures';

type Ledger = Map<string, { beforeContent: string; afterContent: string; deleted: boolean; existedBefore: boolean; sha256?: string }>;

function ctxFor(root: string) {
  return { root, ledger: new Map() as Ledger, emitRuntime: async () => undefined };
}

/** The pending record the code mode writes from the ledger (codeMode.ts), then the real revert. */
async function undoRun(root: string, ledger: Ledger) {
  const events: Array<{ type: string; payload: unknown }> = [];
  const record = {
    runId: 'run-undo', sessionId: 's', projectRoot: root, projectName: 'p', prompt: '', instructionPaths: [], isGit: false,
    unifiedDiff: '', createdAt: 0,
    files: Array.from(ledger.entries()).map(([filePath, entry]) => ({
      path: filePath, beforeContent: entry.beforeContent, afterContent: entry.afterContent, deleted: entry.deleted,
      existedBefore: entry.existedBefore, ...(entry.sha256 ? { sha256: entry.sha256 } : {}),
    })),
  };
  const host = {} as never;
  const emitRuntime = async (type: string, payload: unknown) => { events.push({ type, payload }); };
  await revertPendingChanges(host, record as never, async () => undefined, emitRuntime as never);
  return events;
}

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

describe('undo of files made by make_document', () => {
  it('removes the made and edited and converted files and leaves the original byte for byte the same', async () => {
    const root = await tempDir();
    const original = await writeBytes(root, 'Plan.docx', docxWithBody(SPLIT_PARAGRAPH));
    const originalBytes = await readFile(original);
    await writeFile(path.join(root, 'Notes.md'), '# Notes\n\nA paragraph.\n');
    const ctx = ctxFor(root);

    const edited = await runMakeDocumentCode({ name: 'make_document', input: { action: 'edit', path: 'Plan.docx', ops: [{ op: 'set_text', at: 'p1', text: 'Changed.' }] } } as never, ctx as never);
    const converted = await runMakeDocumentCode({ name: 'make_document', input: { action: 'convert', path: 'Notes.md' } } as never, ctx as never);
    const made = await runMakeDocumentCode({ name: 'make_document', input: { action: 'create', name: 'Made', document: { kind: 'report', title: 'Made', theme: 'plain', pages: [{ title: 'One', blocks: [{ type: 'text', text: 'Invented.' }] }] } } } as never, ctx as never);
    expect(edited.isError).toBeFalsy();
    expect(converted.isError).toBeFalsy();
    expect(made.isError).toBeFalsy();
    expect([...ctx.ledger.keys()].sort()).toEqual(['Made.docx', 'Notes.docx', 'Plan edited.docx'].sort());

    const events = await undoRun(root, ctx.ledger);
    for (const name of ['Made.docx', 'Notes.docx', 'Plan edited.docx']) expect(existsSync(path.join(root, name)), name).toBe(false);
    expect(sha(await readFile(original))).toBe(sha(originalBytes));
    expect(events.filter((e) => e.type === 'file.reverted')).toHaveLength(3);
    expect(events.some((e) => e.type === 'file.revert.failed')).toBe(false);
  }, 120_000);

  it('keeps a made file the person changed after the agent made it, and says so', async () => {
    const root = await tempDir();
    const ctx = ctxFor(root);
    await runMakeDocumentCode({ name: 'make_document', input: { action: 'create', name: 'Mine later', document: { kind: 'report', title: 'Mine later', theme: 'plain', pages: [{ title: 'One', blocks: [{ type: 'text', text: 'Invented.' }] }] } } } as never, ctx as never);
    const target = path.join(root, 'Mine later.docx');
    const personal = Buffer.from('the person wrote this instead');
    await writeFile(target, personal);

    const events = await undoRun(root, ctx.ledger);
    expect(existsSync(target)).toBe(true);
    expect((await readFile(target)).equals(personal)).toBe(true);
    expect(events).toContainEqual({ type: 'file.revert.failed', payload: { path: 'Mine later.docx', message: 'changed since it was made, so it was left as it is' } });
  }, 120_000);

  it('records the hash of a made file so the record can tell it apart', async () => {
    const root = await tempDir();
    const ctx = ctxFor(root);
    await runMakeDocumentCode({ name: 'make_document', input: { action: 'create', name: 'Hashed', document: { kind: 'report', title: 'Hashed', theme: 'plain', pages: [{ title: 'One', blocks: [{ type: 'text', text: 'x' }] }] } } } as never, ctx as never);
    const entry = ctx.ledger.get('Hashed.docx');
    expect(entry?.sha256).toBe(sha(await readFile(path.join(root, 'Hashed.docx'))));
    expect(entry?.existedBefore).toBe(false);
    void makeFile;
  }, 60_000);
});

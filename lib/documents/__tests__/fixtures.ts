/** Test files only: made by the engine, or hand-built from small XML strings. Every name and value is invented. */
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { writeZip } from '../office/zip';
import { createDocument } from '../index';

export async function tempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'docs-test-'));
}

export const REPORT = {
  kind: 'report',
  title: 'Invented report',
  theme: 'editorial',
  pages: [
    {
      title: 'Heading one',
      blocks: [
        { type: 'heading', text: 'Heading one', level: 1 },
        { type: 'text', text: 'The first paragraph of invented notes.' },
        { type: 'bullets', items: ['First point', 'Second point'] },
        { type: 'table', header: ['Item', 'Amount'], rows: [['Rent', 1200], ['Food', 300]] },
      ],
    },
  ],
};

export const DECK = {
  kind: 'deck',
  title: 'Invented deck',
  theme: 'plain',
  pages: [
    {
      title: 'Slide one title',
      blocks: [
        { type: 'text', text: 'Body text on the first slide.' },
        { type: 'chart', kind: 'bar', categories: ['Q1', 'Q2'], series: [{ name: 'Sales', values: [3, 4] }] },
      ],
      notes: 'A speaker note for slide one.',
    },
    {
      title: 'Slide two title',
      blocks: [
        { type: 'text', text: 'Second slide body.' },
        { type: 'table', header: ['Quarter', 'Sales'], rows: [['Q1', 3], ['Q2', 4]] },
      ],
    },
  ],
};

export const SHEET = {
  kind: 'sheet',
  title: 'Invented budget',
  theme: 'plain',
  sheets: [
    {
      name: 'Budget',
      columns: [{ header: 'Item' }, { header: 'Amount', format: 'number' }, { header: 'Double', format: 'number' }],
      rows: [
        ['Rent', 1200, { formula: 'B2*2' }],
        ['Food', 300, { formula: 'B3*2' }],
        ['Total', { formula: 'SUM(B2:B3)' }, { formula: 'SUM(C2:C3)' }],
      ],
    },
  ],
};

export async function makeFile(kind: 'report' | 'deck' | 'sheet', name: string, dir?: string): Promise<string> {
  const folder = dir ?? (await tempDir());
  const model = kind === 'report' ? REPORT : kind === 'deck' ? DECK : SHEET;
  // The deck fixture uses the slide writer: these tests read its native chart and table objects, which Codesign's layouts do not write.
  const result = await createDocument(model, folder, name, kind === 'deck' ? 'slides' : undefined);
  if (!result.ok || !result.path) throw new Error(`fixture not made: ${result.errors?.join('; ')}`);
  return result.path;
}

/** A small zip with the given entries, written by the repository's own writer (deflated, CRC checked). */
export function zipOf(entries: Record<string, string | Buffer>): Buffer {
  const map = new Map<string, Buffer>();
  for (const [name, data] of Object.entries(entries)) map.set(name, Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8'));
  return writeZip(map);
}

export async function writeBytes(dir: string, name: string, bytes: Buffer): Promise<string> {
  const file = path.join(dir, name);
  await writeFile(file, bytes);
  return file;
}

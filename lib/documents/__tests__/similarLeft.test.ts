import { describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { applyDocumentEdits } from '../edit';
import { docxWithBody } from './editFixtures';
import { tempDir } from './fixtures';

const para = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

describe('a text change says what similar wording was left alone', () => {
  it('names the paragraph that holds the same words and was not changed', async () => {
    const folder = await tempDir();
    const file = path.join(folder, 'Report.docx');
    await writeFile(file, docxWithBody([para('Forty households are on the waiting list.'), para('Waiting list of forty households')].join('')));
    const out = await applyDocumentEdits(file, { ops: [{ op: 'replace_text', at: 'p1', find: 'Forty households', text: 'Fifty households' }], track: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const note = out.changes.find((line) => line.startsWith('Left as they were'));
    expect(note).toContain('p2 "Waiting list of forty households"');
    expect(note).toContain('Say if any should change too.');
    expect(await readFile(file)).toBeDefined();
  });

  it('says nothing when no other paragraph has the same wording', async () => {
    const folder = await tempDir();
    const file = path.join(folder, 'Plain.docx');
    await writeFile(file, docxWithBody([para('The budget is set.'), para('Unrelated words here.')].join('')));
    const out = await applyDocumentEdits(file, { ops: [{ op: 'replace_text', at: 'p1', find: 'budget is set', text: 'budget is final' }], track: false });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.changes.some((line) => line.startsWith('Left as they were'))).toBe(false);
  });
});

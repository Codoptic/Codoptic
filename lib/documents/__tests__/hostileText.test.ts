import { describe, expect, it } from 'vitest';
import { shiftFormula } from '../edit/refs';
import { readDocumentBytes } from '../read';
import { docxWithBody } from './editFixtures';

describe('text from a stranger is searched in linear time', () => {
  it('a formula of a hundred thousand references is shifted in about a second', () => {
    const formula = 'A1+'.repeat(100_000) + 'A1';
    const started = Date.now();
    const out = shiftFormula(formula, 'Sheet1', 'Sheet1', 1, 1);
    expect(out.startsWith('A2+')).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  }, 20_000);

  it('a paragraph of a hundred thousand identical runs is refused as a bomb, quickly', async () => {
    const runs = '<w:r><w:t>x</w:t></w:r>'.repeat(100_000);
    const started = Date.now();
    const out = await readDocumentBytes(docxWithBody(`<w:p>${runs}</w:p>`), 'bomb.docx', {});
    expect(out.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(5000);
  }, 60_000);

  it('a paragraph of twenty thousand varied runs is read in about a second', async () => {
    const { randomBytes } = await import('node:crypto');
    const runs = Array.from({ length: 20_000 }, (_, i) => `<w:r><w:t>${randomBytes(6).toString('hex')}${i}</w:t></w:r>`).join('');
    const started = Date.now();
    const out = await readDocumentBytes(docxWithBody(`<w:p>${runs}</w:p>`), 'many.docx', {});
    expect(out.ok, out.ok ? '' : out.reason).toBe(true);
    expect(Date.now() - started).toBeLessThan(5000);
  }, 60_000);
});

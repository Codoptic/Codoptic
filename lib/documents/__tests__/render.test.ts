import { describe, expect, it } from 'vitest';
import { renderToPdf, SOFFICE_CANDIDATES } from '../render';
import { access } from 'node:fs/promises';

describe('render', () => {
  it('says plainly when LibreOffice is missing, and never guesses the look', async () => {
    const present = await access(SOFFICE_CANDIDATES[0] ?? '').then(() => true, () => false);
    if (present) return;
    const result = await renderToPdf('/nonexistent/file.pptx');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toMatch(/could not be checked/);
  });
});

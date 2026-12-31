import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkDrawnPages, readDrawnPages } from '../drawnCheck';

const ROUND10 = join(__dirname, 'fixtures', 'round10-deck-hard.pdf');

describe('the drawn-file check', () => {
  it('fails round10 deck-hard pages 1 and 2, where the title runs over the text and the table', async () => {
    const pages = await readDrawnPages(new Uint8Array(readFileSync(ROUND10)));
    const issues = checkDrawnPages(pages.slice(0, 2));
    expect(issues.some((i) => i.page === 1 && i.kind === 'overlap')).toBe(true);
    expect(issues.some((i) => i.page === 2 && i.kind === 'overlap')).toBe(true);
  }, 60_000);
});

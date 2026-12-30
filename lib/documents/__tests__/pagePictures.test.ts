import { describe, expect, it } from 'vitest';
import { pageCoverage, PDF_PAGES_SWIFT } from '../pagePictures';

describe('page pictures', () => {
  it('says when some pages could not be drawn, and nothing when all were', () => {
    expect(pageCoverage(6, 6)).toBeUndefined();
    expect(pageCoverage(6, 1)).toBe('1 of 6 pages could be drawn');
  });

  it('draws each PDF page with PDFKit at a set resolution', () => {
    expect(PDF_PAGES_SWIFT).toContain('PDFDocument');
    expect(PDF_PAGES_SWIFT).toContain('page-%02d.png');
  });
});

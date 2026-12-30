import { describe, expect, it } from 'vitest';
import { pageCoverage } from '../pagePictures';
import { PDF_PAGES_JXA } from '../pdfJxa';

describe('page pictures', () => {
  it('says when some pages could not be drawn, and nothing when all were', () => {
    expect(pageCoverage(6, 6)).toBeUndefined();
    expect(pageCoverage(6, 1)).toBe('1 of 6 pages could be drawn');
  });

  it('reports nothing for a workbook, which has no page count in the model', () => {
    expect(pageCoverage(0, 1)).toBeUndefined();
    expect(pageCoverage(0, 3)).toBeUndefined();
  });

  it('draws each PDF page with PDFKit at a set resolution, named in page order', () => {
    expect(PDF_PAGES_JXA).toContain('PDFDocument');
    expect(PDF_PAGES_JXA).toContain("'/page-' + String(i + 1).padStart(2, '0') + '.png'");
  });
});

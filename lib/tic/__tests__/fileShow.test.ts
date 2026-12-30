/** How a file is named and sized on its card, and which picture is a document's first page. Pure: no disk, no network. */
import { describe, expect, it } from 'vitest';
import { kindOf, pageOneOf, sizeOf, splitPages } from '../fileShow';

describe('naming a file by its kind', () => {
  it.each([
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'plan.docx', 'Word document'],
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'budget.xlsx', 'Excel workbook'],
    ['application/vnd.openxmlformats-officedocument.presentationml.presentation', 'deck.pptx', 'PowerPoint presentation'],
    ['application/pdf', 'plan.pdf', 'PDF'],
    ['text/csv', 'rows.csv', 'CSV'],
    ['text/plain', 'notes.txt', 'Text file'],
    ['application/octet-stream', 'unknown.bin', 'File'],
  ])('%s is shown as %s', (mime, name, words) => {
    expect(kindOf(mime, name)).toBe(words);
  });

  it('never shows a MIME type to the person', () => {
    expect(kindOf('application/vnd.something-odd', 'x.odd')).not.toContain('vnd');
  });
});

describe('sizing a file', () => {
  it('shows bytes in KB or MB, and nothing when the size is not known', () => {
    expect(sizeOf(48 * 1024)).toBe('48 KB');
    expect(sizeOf(3 * 1024 * 1024)).toBe('3.0 MB');
    expect(sizeOf(undefined)).toBe('');
  });
});

describe('a document\'s first page', () => {
  it('is the picture named "<file> page 1.png" beside it, and only that one', () => {
    const files = [
      { path: 'docs/plan.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: 'plan.docx' },
      { path: 'docs/plan.docx page 1.png', mime: 'image/png', name: 'plan.docx page 1.png' },
      { path: 'images/other.png', mime: 'image/png', name: 'other.png' },
    ];
    const pages = pageOneOf(files);
    expect(pages.get('plan.docx')?.path).toBe('docs/plan.docx page 1.png');
    expect(pages.has('other.png')).toBe(false);
  });

  it('is not a second file: the files left to show or send leave it out', () => {
    const files = [
      { path: 'docs/plan.pdf', mime: 'application/pdf', name: 'plan.pdf' },
      { path: 'docs/plan.pdf page 1.png', mime: 'image/png', name: 'plan.pdf page 1.png' },
    ];
    const { cards } = splitPages(files);
    expect(cards.map((file) => file.name)).toEqual(['plan.pdf']);
  });
});

import { describe, expect, it } from 'vitest';
import { EXPORT_FORMATS, exportFileName, exportNotes, isExportFormat } from './formats';

describe('export formats', () => {
  it('names each format in plain words, with its file type', () => {
    const labels = EXPORT_FORMATS.map((f) => `${f.label} (.${f.extension})`);
    expect(labels).toEqual([
      'PDF: exact look (.pdf)',
      'PNG picture, 1x (.png)',
      'PNG picture, 2x, sharper (.png)',
      'PowerPoint, one slide per board (.pptx)',
      'Word: edit the text (.docx)',
      'SVG: text stays text (.svg)',
      'Web page, one file that works offline (.html)',
    ]);
  });

  it('accepts only the known format names', () => {
    expect(isExportFormat('pdf')).toBe(true);
    expect(isExportFormat('png2x')).toBe(true);
    expect(isExportFormat('docx')).toBe(true);
    expect(isExportFormat('svg')).toBe(true);
    expect(isExportFormat('gif')).toBe(false);
  });
});

describe('export file names', () => {
  it('uses the design title and keeps it safe on Windows and Mac', () => {
    expect(exportFileName('Q3 / plan: "final"?', 'pdf')).toBe('Q3 plan final.pdf');
    expect(exportFileName('../../etc/passwd', 'png')).toBe('etcpasswd.png');
    expect(exportFileName('  .hidden. ', 'html')).toBe('hidden.html');
  });

  it('falls back to a plain name when the title holds nothing usable', () => {
    expect(exportFileName('***', 'pptx')).toBe('Codesign.pptx');
    expect(exportFileName('', 'pdf')).toBe('Codesign.pdf');
  });

  it('caps the name length and adds a board name when a picture is for one board', () => {
    const long = exportFileName('a'.repeat(300), 'pdf');
    expect(long.length).toBeLessThanOrEqual(84);
    expect(exportFileName('Home', 'png', 'Log in screen')).toBe('Home - Log in screen.png');
  });
});

describe('export notes', () => {
  it('says what was kept as a picture in plain words, counted by reason', () => {
    const notes = exportNotes({
      slides: 3,
      textBoxes: 9,
      shapes: 4,
      pictures: [
        { board: 'b1', element: 'e1', reason: 'a rounded shape, kept as a picture' },
        { board: 'b2', element: 'e2', reason: 'a rounded shape, kept as a picture' },
        { board: 'b2', element: 'e3', reason: 'an svg drawing, kept as a picture' },
      ],
    });
    expect(notes).toEqual([
      'Two rounded shapes were kept as pictures, so they are not editable in PowerPoint.',
      'One svg drawing was kept as a picture, so it is not editable in PowerPoint.',
    ]);
  });

  it('says nothing when everything was kept', () => {
    expect(exportNotes({ slides: 1, textBoxes: 2, shapes: 0, pictures: [] })).toEqual([]);
  });
});

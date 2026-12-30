/**
 * Page numbers for a report's contents. The numbers come from the pages as they are drawn, not from an estimate: the
 * report is rendered, each heading's page is read from the text, and the contents are written again until the numbers
 * stop changing. The page text is read with macOS PDFKit through osascript (JavaScript for Automation).
 */
import { pdfPageTexts } from './pdfJxa';

export { pdfPageTexts };

/** The page, counted from 1, on which each title stands alone as a line. Contents lines carry numbers, so they do not match. */
export function headingPages(pageTexts: string[], titles: string[]): (number | undefined)[] {
  return titles.map((title) => {
    const index = pageTexts.findIndex((text) => text.split(/\r?\n|\r/).some((line) => line.trim() === title));
    return index < 0 ? undefined : index + 1;
  });
}


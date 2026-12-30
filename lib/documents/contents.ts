/**
 * Page numbers for a report's contents. The numbers come from the pages as they are drawn, not from an estimate: the
 * report is rendered, each heading's page is read from the text, and the contents are written again until the numbers
 * stop changing. The page text is read with macOS PDFKit through osascript (JavaScript for Automation).
 */
import { pdfPageTexts } from './pdfJxa';

export { pdfPageTexts };

const squash = (s: string): string => s.replace(/\s+/g, ' ').trim();
/** A contents line: dot leaders and a page number. These never count as a heading. */
const isLeaderLine = (line: string): boolean => /\.{3,}/.test(line);
/** The most lines a heading can wrap over in the drawn page. */
const MAX_WRAP = 3;

/**
 * The page, counted from 1, on which each title starts. A title is found as one line, or over up to three wrapped lines
 * of the drawn page. Pages are searched in order from the page of the title before, so a word that repeats in the body
 * of an earlier page does not take the place of the heading. Contents lines (with dot leaders) never count.
 */
export function headingPages(pageTexts: string[], titles: string[]): (number | undefined)[] {
  let from = 0;
  return titles.map((title) => {
    const want = squash(title);
    for (let p = from; p < pageTexts.length; p++) {
      const lines = (pageTexts[p] ?? '').split(/\r?\n|\r/).filter((line) => !isLeaderLine(line));
      for (let start = 0; start < lines.length; start++) {
        for (let width = 1; width <= MAX_WRAP && start + width <= lines.length; width++) {
          const joined = squash(lines.slice(start, start + width).join(' '));
          if (joined === want) {
            from = p;
            return p + 1;
          }
        }
      }
    }
    return undefined;
  });
}


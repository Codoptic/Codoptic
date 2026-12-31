/**
 * Looks at drawn pages. Reads each picture's pixels and measures where the ink is, so the look step finds empty
 * lower areas, content at the edge and nearly blank pages without a model. The findings go back with the pictures.
 */
import { PNG } from 'pngjs';

export interface PageMeasure {
  width: number;
  height: number;
  /** The first and last rows and the left and right columns that carry ink, as fractions of the page. */
  top: number;
  bottom: number;
  left: number;
  right: number;
  /** Share of the page that carries ink. */
  inked: number;
  /** Last ink row inside the body, above the footer band (the bottom 10% of the page). */
  bodyBottom: number;
  /** The most ink in the top or bottom two rows, as a share of the row. A solid band fills its row; cut-off text does not. */
  topEdge: number;
  bottomEdge: number;
  /** Share of the rows between the first and last ink row that carry no ink at all: a blank middle reads as a half-empty page. */
  blankRows: number;
}

export interface LookFinding {
  page: number;
  check: 'empty-lower-area' | 'edge-run' | 'nearly-empty' | 'edge-clip' | 'short-last-page' | 'half-empty';
  detail: string;
}

const FOOTER_BAND = 0.1;
const INK_DIFFERENCE = 40;

/** Reads a PNG picture and measures its ink. Background is the colour of the top-left pixel. */
export function lookAtPicture(buffer: Buffer): PageMeasure {
  const png = PNG.sync.read(buffer);
  const { width, height, data } = png;
  const bg = [data[0] ?? 255, data[1] ?? 255, data[2] ?? 255];
  const rowInk = new Array<number>(height).fill(0);
  let top = height;
  let bottom = -1;
  let left = width;
  let right = -1;
  let bodyBottom = -1;
  let inked = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const diff = Math.max(Math.abs((data[i] ?? 0) - bg[0]!), Math.abs((data[i + 1] ?? 0) - bg[1]!), Math.abs((data[i + 2] ?? 0) - bg[2]!));
      if (diff < INK_DIFFERENCE) continue;
      inked++;
      rowInk[y] = (rowInk[y] ?? 0) + 1;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < height * (1 - FOOTER_BAND) && y > bodyBottom) bodyBottom = y;
    }
  }
  const none = bottom < 0;
  return {
    width,
    height,
    top: none ? 0 : top / height,
    bottom: none ? 0 : bottom / height,
    left: none ? 0 : left / width,
    right: none ? 0 : right / width,
    inked: inked / (width * height),
    bodyBottom: bodyBottom < 0 ? 0 : bodyBottom / height,
    topEdge: Math.max(rowInk[0] ?? 0, rowInk[1] ?? 0) / width,
    bottomEdge: Math.max(rowInk[height - 1] ?? 0, rowInk[height - 2] ?? 0) / width,
    blankRows: none ? 0 : rowsBlank(rowInk, top, bottom),
  };
}

/** Share of the rows from `top` to `bottom` (inclusive, in pixels) that carry no ink. */
function rowsBlank(rowInk: number[], top: number, bottom: number): number {
  const span = bottom - top + 1;
  let blank = 0;
  for (let y = top; y <= bottom; y++) if (!rowInk[y]) blank++;
  return span > 0 ? blank / span : 0;
}

/** Findings for one page. `kind` says whether the page is a deck slide, a report page or a poster. */
export function lookFindings(page: number, m: PageMeasure, kind: 'deck' | 'report' | 'sheet' | 'poster', fullPage = kind === 'deck', last = false): LookFinding[] {
  const out: LookFinding[] = [];
  if (m.inked < 0.005) {
    out.push({ page, check: 'nearly-empty', detail: 'the page is almost blank' });
    return out;
  }
  // Slides, and a one-page brief: the body (below the title, above the footer) should reach down to the lower third.
  if (fullPage) {
    const bodyTop = Math.max(m.top, 0.25);
    const bodyEnd = 1 - FOOTER_BAND;
    const span = bodyEnd - bodyTop;
    const emptyShare = span > 0 ? Math.max(0, (bodyEnd - m.bodyBottom) / span) : 0;
    if (emptyShare > 0.35) out.push({ page, check: 'empty-lower-area', detail: `the lower ${Math.round(emptyShare * 100)}% of the body is empty; enlarge the content or use a layout with more room` });
  }
  // Every kind: text on the top or bottom edge is cut off. A solid band that fills its row is a design, not a cut.
  const clipped = (edge: number) => edge > 0.002 && edge < 0.9;
  if (clipped(m.topEdge) || clipped(m.bottomEdge)) out.push({ page, check: 'edge-clip', detail: 'text reaches the top or bottom edge of the page and may be cut off; move it in from the edge' });
  // Slides and posters: a page whose content leaves more than half the space between its first and last line blank looks unfinished.
  if ((kind === 'deck' || kind === 'poster') && m.blankRows > 0.5) out.push({ page, check: 'half-empty', detail: `more than half of this page is empty (${Math.round(m.blankRows * 100)}%); enlarge the content or use a layout with more room` });
  // The last page of a report with a few lines only: a reader sees a nearly empty page. The fix is to move a block back
  // to the page before, or tighten that page, so this one is not left with a few lines.
  if (last && kind === 'report' && m.bodyBottom - m.top < 0.2) {
    out.push({ page, check: 'short-last-page', detail: 'the last page has only a few lines; move its last block to the page before, or shorten the page before so these lines fit on it' });
  }
  // Decks carry full-bleed panels and bands by design; their margins are measured from the boxes instead.
  if ((kind === 'report' || kind === 'sheet') && (m.left < 0.02 || m.right > 0.98)) {
    out.push({ page, check: 'edge-run', detail: 'ink runs to the page edge; the margin is missing' });
  }
  return out;
}

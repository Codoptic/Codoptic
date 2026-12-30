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
}

export interface LookFinding {
  page: number;
  check: 'empty-lower-area' | 'edge-run' | 'nearly-empty';
  detail: string;
}

const FOOTER_BAND = 0.1;
const INK_DIFFERENCE = 40;

/** Reads a PNG picture and measures its ink. Background is the colour of the top-left pixel. */
export function lookAtPicture(buffer: Buffer): PageMeasure {
  const png = PNG.sync.read(buffer);
  const { width, height, data } = png;
  const bg = [data[0] ?? 255, data[1] ?? 255, data[2] ?? 255];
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
  };
}

/** Findings for one page. `kind` says whether the page is a deck slide, a report page or a poster. */
export function lookFindings(page: number, m: PageMeasure, kind: 'deck' | 'report' | 'sheet' | 'poster', fullPage = kind === 'deck'): LookFinding[] {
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
  if (kind !== 'poster' && (m.left < 0.02 || m.right > 0.98)) {
    out.push({ page, check: 'edge-run', detail: 'ink runs to the page edge; the margin is missing' });
  }
  return out;
}

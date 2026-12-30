/**
 * The offline document for exports: the chosen boards as they are written, with the design's tokens as CSS properties.
 * It has no script, no network and no outside address, so the same document prints, draws and opens offline.
 */
import { cssValueProblem, ID_RE } from '../allow';
import { writeHtml } from '../html';
import type { Design } from '../types';

const TOKEN_NAME_RE = /^[a-z][a-z0-9-]{0,60}$/;

/** Only the pictures the caller supplies as data addresses can load; everything else is left out. */
const OFFLINE_CSP = "default-src 'none'; img-src data: blob:; font-src data:; style-src 'unsafe-inline'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

export interface DocumentOptions {
  /** Asset id to a data address. Anything else is left out. */
  assets?: Record<string, string>;
  /** Page breaks between boards, for printing. */
  paged?: boolean;
  /** Takes the boards' own background away, so a picture of them is clear where nothing is painted. */
  clearBackground?: boolean;
  title?: string;
}

export function tokenCss(design: Design): string {
  return design.tokens
    .filter((t) => TOKEN_NAME_RE.test(t.name) && cssValueProblem(t.value) === null)
    .map((t) => `--${t.name}: ${t.value};`)
    .join(' ');
}

export function designHtml(design: Design, boardIds: string[], options: DocumentOptions = {}): string {
  const assets: Record<string, string> = {};
  for (const [id, url] of Object.entries(options.assets ?? {})) {
    if (ID_RE.test(id) && /^data:image\//.test(url) && url.length <= 50_000_000) assets[id] = url;
  }
  const sections = boardIds.map((id, index) => {
    const board = design.boards.find((b) => b.id === id);
    if (!board) throw new Error(`There is no board "${id}".`);
    const size = board.fluid ? '' : `height:${board.h}px;`;
    // A break before each board after the first, so printing never leaves an empty page at the end.
    const brk = options.paged && index > 0 ? 'break-before:page;' : '';
    const body = writeHtml(board.root, { asset: (aid) => assets[aid] });
    return `<section data-board="${board.id}" style="position:relative;overflow:hidden;width:${board.w}px;${size}${brk}">\n${body}\n</section>`;
  });
  const title = (options.title ?? design.title).replace(/[<>&"]/g, '');
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${OFFLINE_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    `<title>${title}</title>`,
    `<style>:root { ${tokenCss(design)} } html, body { margin: 0; }${options.clearBackground ? ' html, body, section[data-board], section[data-board] > :first-child { background: transparent !important; }' : ''}</style>`,
    '</head><body>',
    ...sections,
    '</body></html>',
  ].join('\n');
}

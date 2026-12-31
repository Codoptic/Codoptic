/**
 * The offline document for exports: the chosen boards as they are written, with the design's tokens as CSS properties.
 * It has no script, no network and no outside address, so the same document prints, draws and opens offline.
 */
import { cssValueProblem, ID_RE } from '../allow';
import { writeHtml } from '../html';
import { bundledFacesFor, faceCss, faceById, OFL_COMMENT } from '../fonts';
import type { Design } from '../types';
import { reflowCss } from './reflow';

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

/** Each element gets a real id next to its data-cid, so an in-page link such as #menu reaches it in the written file. */
export function withElementIds(html: string): string {
  return html.replace(/data-cid="([A-Za-z0-9_-]{1,64})"/g, (match, id: string) => `id="${id}" ${match}`);
}

export function designHtml(design: Design, boardIds: string[], options: DocumentOptions = {}): string {
  const assets: Record<string, string> = {};
  for (const [id, url] of Object.entries(options.assets ?? {})) {
    // A picture, or a bundled font the design needs (its id names the face, so nothing else can be written as a font).
    const font = faceById(id) !== undefined && /^data:font\/woff2;base64,/.test(url);
    if (ID_RE.test(id) && (font || /^data:image\//.test(url)) && url.length <= 50_000_000) assets[id] = url;
  }
  const sections = boardIds.map((id, index) => {
    const board = design.boards.find((b) => b.id === id);
    if (!board) throw new Error(`There is no board "${id}".`);
    // A web page (fluid) fills the browser's width and grows in height; other boards keep their size.
    const size = board.fluid ? 'width:100%;' : `width:${board.w}px;height:${board.h}px;`;
    // A break before each board after the first, so printing never leaves an empty page at the end.
    const brk = options.paged && index > 0 ? 'break-before:page;' : '';
    const body = withElementIds(writeHtml(board.root, { asset: (aid) => assets[aid] }));
    return `<section data-board="${board.id}"${board.fluid ? ' data-web=""' : ''} style="position:relative;overflow:hidden;${size}${brk}">\n${body}\n</section>`;
  });
  // A web page on a phone needs a viewport tag, or the phone lays it out at desktop width.
  const web = boardIds.some((id) => design.boards.find((b) => b.id === id)?.fluid);
  const phone = web ? '<meta name="viewport" content="width=device-width, initial-scale=1">' : '';
  const fluidRoots = boardIds.map((id) => design.boards.find((b) => b.id === id)).filter((b) => b?.fluid);
  const reflow = web ? `<style>${fluidRoots.map((b) => reflowCss('section[data-web]', b!.root)).join('')}</style>` : '';
  // Each bundled font the design uses is written in, with its licence line. A font with no bytes is left out, as a picture is.
  const faces = bundledFacesFor(design).flatMap((face) => (assets[face.id] ? [faceCss(face, assets[face.id]!)] : []));
  const fontStyle = faces.length ? `${OFL_COMMENT} ${faces.join(' ')} ` : '';
  const title = (options.title ?? design.title).replace(/[<>&"]/g, '');
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${OFFLINE_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    phone,
    `<title>${title}</title>`,
    `<style>${fontStyle}:root { ${tokenCss(design)} } html, body { margin: 0; }${options.clearBackground ? ' html, body, section[data-board], section[data-board] > :first-child { background: transparent !important; }' : ''}</style>`,
    reflow,
    '</head><body>',
    ...sections,
    '</body></html>',
  ].join('\n');
}

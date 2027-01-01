/**
 * Word from a design: the words of each board, in reading order, as editable Word text, with its pictures. Charts and drawings
 * are not written (Word keeps the words and the pictures only), and the notes say what was left out. The look is the nearest of
 * Word's built-in themes, not the design's own fonts and colours: PDF is the exact look.
 */
import { encode } from '@/lib/documents';
import type { Block, DocumentModel, Page } from '@/lib/documents/model';
import type { ThemeName } from '@/lib/documents/themes';
import { pictureSize, type PictureInfo } from '@/lib/documents/image';
import { TEXT_TAGS, isElement, textOf, directTextOf } from '@/lib/codesign/checks/context';
import type { Board, Design, DesignElement, DesignNode } from '@/lib/codesign/types';

const HEADING_LEVEL: Record<string, 1 | 2 | 3> = { h1: 1, h2: 2, h3: 3, h4: 3, h5: 3, h6: 3 };
const ASSET_SRC = /^asset:([A-Za-z0-9_-]{1,64})$/;
const PICTURE_DATA = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/;

export interface WordNotes {
  charts: number;
  drawings: number;
  missingPictures: number;
  unsupportedPictures: number;
}

export interface WordPlan {
  doc: DocumentModel;
  pictures: Map<string, PictureInfo>;
  left: WordNotes;
}

/** The nearest built-in Word theme: a dark board reads as `night`, anything else as `plain`. */
export function nearestTheme(board: Board | undefined): ThemeName {
  const bg = board?.root.style['background-color'];
  const m = bg ? /rgba?\(\s*(\d+)[ ,]+(\d+)[ ,]+(\d+)/.exec(bg) : null;
  if (!m) return 'plain';
  const [r, g, b] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return 0.299 * r + 0.587 * g + 0.114 * b < 110 ? 'night' : 'plain';
}

/** The design's words and pictures as a report, one page per board. Pure: nothing is written here. */
export function wordPlan(design: Design, boardIds: string[], assets: Record<string, string>): WordPlan {
  const pictures = new Map<string, PictureInfo>();
  const left: WordNotes = { charts: 0, drawings: 0, missingPictures: 0, unsupportedPictures: 0 };
  const pages: Page[] = [];
  const boards = boardIds.map((id) => design.boards.find((b) => b.id === id)).filter((b): b is Board => b !== undefined);
  boards.forEach((board, index) => {
    const blocks: Block[] = [];
    const used = new Set<string>();
    collect(board.root, blocks, left, assets, pictures, used);
    pages.push({ title: board.name || `Board ${index + 1}`, blocks, newPage: index > 0 });
  });
  const theme = nearestTheme(boards[0]);
  const doc: DocumentModel = { kind: 'report', title: design.title || 'Codesign', theme, pages };
  return { doc, pictures, left };
}

function isText(el: DesignElement): boolean {
  return TEXT_TAGS.has(el.tag);
}

/** Visits an element in reading order, turning it into blocks. Hidden elements are left out, as in the drawn board. */
function collect(el: DesignElement, out: Block[], left: WordNotes, assets: Record<string, string>, pictures: Map<string, PictureInfo>, used: Set<string>): void {
  if (el.hidden) return;
  if (el.chart) {
    left.charts += 1;
    return;
  }
  const heading = HEADING_LEVEL[el.tag];
  if (heading) {
    const text = textOf(el);
    if (text) out.push({ type: 'heading', text, level: heading });
    return;
  }
  if (el.tag === 'ul' || el.tag === 'ol') {
    const items = el.children.filter(isElement).filter((c) => c.tag === 'li').map((c) => textOf(c)).filter(Boolean);
    if (items.length) out.push({ type: 'bullets', items });
    return;
  }
  if (el.tag === 'table') {
    const rows = el.children.filter(isElement).filter((c) => c.tag === 'tr').map((tr) => tr.children.filter(isElement).map((cell) => textOf(cell)));
    const [header = [], ...body] = rows;
    if (header.length) out.push({ type: 'table', header, rows: body });
    return;
  }
  if (el.tag === 'img') {
    const src = el.attrs?.src ?? '';
    const match = ASSET_SRC.exec(src);
    if (!match) {
      left.unsupportedPictures += 1;
      return;
    }
    const id = match[1]!;
    const url = assets[id];
    const m = url ? PICTURE_DATA.exec(url) : null;
    if (!m) {
      left.missingPictures += 1;
      return;
    }
    const data = Buffer.from(m[2]!, 'base64');
    const size = pictureSize(data);
    if (!size) {
      left.unsupportedPictures += 1;
      return;
    }
    if (!used.has(id)) {
      pictures.set(id, { type: size.type === 'jpg' ? 'jpg' : 'png', width: size.width, height: size.height, data });
      used.add(id);
    }
    out.push({ type: 'image', path: id, alt: el.attrs?.alt || el.name || 'Picture' });
    return;
  }
  if (el.tag === 'svg') {
    left.drawings += 1;
    return;
  }
  if (isText(el)) {
    const text = textOf(el);
    if (text) out.push({ type: 'text', text });
    return;
  }
  // A container: its own words first, then its children in order.
  const own = directTextOf(el);
  if (own) out.push({ type: 'text', text: own });
  for (const child of el.children as DesignNode[]) if (isElement(child)) collect(child, out, left, assets, pictures, used);
}

/** Plain sentences for what Word could not keep. Empty when all was kept. */
export function wordNotes(left: WordNotes): string[] {
  const notes = ['Word keeps the words and the pictures, in reading order. Fonts and colours are Word\u2019s nearest look; PDF keeps the exact look.'];
  const parts: string[] = [];
  if (left.charts) parts.push(`${left.charts} ${left.charts === 1 ? 'chart' : 'charts'}`);
  if (left.drawings) parts.push(`${left.drawings} ${left.drawings === 1 ? 'drawing' : 'drawings'}`);
  if (parts.length) notes.push(`${parts.join(' and ')} ${left.charts + left.drawings === 1 ? 'was' : 'were'} left out, because Word keeps the words and pictures only.`);
  if (left.missingPictures) notes.push(`${left.missingPictures} ${left.missingPictures === 1 ? 'picture is' : 'pictures are'} not in the design, so ${left.missingPictures === 1 ? 'it was' : 'they were'} left out.`);
  if (left.unsupportedPictures) notes.push(`${left.unsupportedPictures} ${left.unsupportedPictures === 1 ? 'picture is' : 'pictures are'} not a PNG or JPEG, so ${left.unsupportedPictures === 1 ? 'it was' : 'they were'} left out.`);
  return notes;
}

/** The Word file for the chosen boards. */
export async function exportWord(design: Design, boardIds: string[], assets: Record<string, string>): Promise<{ bytes: Buffer; notes: string[] }> {
  const plan = wordPlan(design, boardIds, assets);
  const result = await encode(plan.doc, plan.pictures);
  if (result.kind !== 'docx') throw new Error('Word could not be written for this design.');
  return { bytes: result.bytes, notes: wordNotes(plan.left) };
}

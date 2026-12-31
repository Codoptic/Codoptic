/**
 * The document engine: one entry point that validates a content model, runs the checks, and writes the file in the
 * format its kind needs. The model is kept beside the file so a later change can rewrite one page from it.
 */
import { previewFolder, sidecarPath } from './sidecar';
import { mkdir, mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateDocument, type DocumentModel } from './model';
import { checkDocument, NON_BLOCKING, type CheckReport } from './check';
import { loadDeckPictures } from './pptx';
import { writeSlides } from './slides';
import { codesignSlides } from './codesignSlides';
import { writeReport, wantsContents } from './docx';
import { writeBrief } from './brief';
import { writeForm } from './forms';
import { documentIsRightToLeft, mirrorTableColumns, rightToLeftDocx, rightToLeftPptx, rightToLeftXlsx } from './rtl';
import { headingPages, pdfPageTexts } from './contents';
import { renderToPdf } from './render';
import { countPagesOfBytes } from './pages';
import { writeSheetBook } from './xlsx';
import { loadPicture, type PictureInfo } from './image';
import { chartPng } from './chartSvg';
import { themeFor } from './themes';

export { validateDocument, type DocumentModel } from './model';
export { checkDocument, type CheckReport, type Finding } from './check';
export { THEMES, THEME_NAMES, type ThemeName } from './themes';

export type FileKind = 'pptx' | 'docx' | 'xlsx';

export const EXTENSION: Record<DocumentModel['kind'], FileKind> = { deck: 'pptx', report: 'docx', poster: 'pptx', sheet: 'xlsx' };
export const MIME: Record<FileKind, string> = {
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** Keeps the file name simple and safe: letters, digits, dashes, spaces; no path parts. */
/** Longest name in bytes, so a name plus its extension stays well under common file-system limits. */
const NAME_BYTES = 120;

/**
 * A file name from words in any script: letters and digits of every language (Vietnamese, Chinese, Arabic and others),
 * in one normal form. Path parts, control characters, emoji, punctuation and leading dots or dashes are dropped.
 */
export function safeName(raw: string): string {
  const base = path.basename(raw.replace(/\\/g, '/')).normalize('NFC').replace(/\.(pptx|docx|xlsx|pdf)$/i, '');
  const cleaned = base.replace(/[^\p{L}\p{M}\p{N} _-]+/gu, '').trim().replace(/\s+/g, ' ').replace(/^[ _-]+/, '');
  // Cut by whole characters, never through one, so the name stays valid text.
  let out = '';
  for (const ch of cleaned) {
    if (Buffer.byteLength(out + ch, 'utf8') > NAME_BYTES) break;
    out += ch;
  }
  return out.trim() || 'Document';
}

/** A path that does not exist yet: Plan.pptx, then Plan (2).pptx and so on. Existing files are never overwritten. */
export async function freshPath(folder: string, name: string, ext: string): Promise<string> {
  for (let n = 1; n < 1000; n++) {
    const file = path.join(folder, n === 1 ? `${name}.${ext}` : `${name} (${n}).${ext}`);
    const taken = await access(file).then(() => true, () => false);
    if (!taken) return file;
  }
  throw new Error('no free file name');
}

/** Writes the bytes of a validated document, with its picture data already loaded. */
export async function encode(doc: DocumentModel, pictures: Map<string, PictureInfo>, contentsPages?: (number | undefined)[], deckDrawer?: DeckDrawer): Promise<{ kind: FileKind; bytes: Buffer; notes?: string[] }> {
  const result = await encodeAs(doc, pictures, contentsPages, deckDrawer);
  // A document written mostly in Arabic or Hebrew is set right to left as a whole.
  if (!documentIsRightToLeft(doc)) return result;
  if (result.kind === 'docx') return { ...result, bytes: await rightToLeftDocx(result.bytes) };
  if (result.kind === 'xlsx') return { ...result, bytes: await rightToLeftXlsx(result.bytes) };
  if (result.kind === 'pptx') return { ...result, bytes: await rightToLeftPptx(result.bytes) };
  return result;
}

async function encodeAs(doc: DocumentModel, pictures: Map<string, PictureInfo>, contentsPages?: (number | undefined)[], deckDrawer?: DeckDrawer): Promise<{ kind: FileKind; bytes: Buffer; notes?: string[] }> {
  if (doc.kind === 'sheet') return { kind: 'xlsx', bytes: await writeSheetBook(doc) };
  if (doc.kind === 'report') {
    // Each chart is drawn in the theme as a picture for Word, keyed the way the Word writer looks it up.
    const withCharts = new Map(pictures);
    const theme = themeFor(doc.theme);
    for (const page of doc.pages ?? [])
      for (const block of page.blocks) {
        if (block.type !== 'chart') continue;
        const drawn = chartPng(block, theme);
        withCharts.set(`chart:${block.title ?? ''}:${block.categories.join('|')}`, { type: 'png', ...drawn });
      }
    if (doc.form === 'letter' || doc.form === 'minutes') return { kind: 'docx', bytes: await writeForm(doc, withCharts) };
    // A brief is one page in its own layout, not the report cut short.
    if (doc.form === 'brief') {
      // A brief that runs over its one page is drawn again tighter (smaller words, less space round the contact and
      // notes). LibreOffice is needed to count pages; without it the first draw stands.
      const first = await writeBrief(doc, withCharts);
      const pages = await countPagesOfBytes(first, 'docx');
      if (pages === undefined || pages <= 1) return { kind: 'docx', bytes: first };
      return { kind: 'docx', bytes: await writeBrief(doc, withCharts, { tight: true }) };
    }
    return { kind: 'docx', bytes: await writeReport(doc, withCharts, contentsPages) };
  }
  // A deck or a flyer is drawn with Codesign's layouts when it can be; the older slide writer is the fallback, and the reply says so.
  const slidesDoc = documentIsRightToLeft(doc) ? mirrorTableColumns(doc) : doc;
  // Codesign's layouts do not yet set right-to-left decks, so those keep the slide writer.
  if (deckDrawer !== 'slides' && !documentIsRightToLeft(doc)) {
    const drawn = await codesignSlides(slidesDoc, pictures);
    if (drawn.ok) return { kind: 'pptx', bytes: drawn.bytes, notes: drawn.notes };
    return { kind: 'pptx', bytes: await writeSlides(slidesDoc, pictures), notes: [`Codesign layouts were not used: ${drawn.errors.join('; ')}`] };
  }
  return { kind: 'pptx', bytes: await writeSlides(slidesDoc, pictures) };
}

/** `slides` draws a deck or flyer with the older slide writer instead of Codesign's layouts (for tests of that writer). */
export type DeckDrawer = 'codesign' | 'slides';

export interface CreateResult {
  ok: boolean;
  errors?: string[];
  path?: string;
  kind?: FileKind;
  report?: CheckReport;
  /** Picture files that could not be used. They are left out and named here. */
  pictureErrors?: string[];
  /** What the drawing could not do as asked, in plain words: a page drawn more simply, or a fallback writer used. */
  notes?: string[];
}

/** The text of each drawn page of a Word file, or undefined when it cannot be drawn here. */
async function drawnPageTexts(bytes: Buffer): Promise<string[] | undefined> {
  const work = await mkdtemp(path.join(os.tmpdir(), 'toc-pass-'));
  try {
    const probe = path.join(work, 'report.docx');
    await writeFile(probe, bytes);
    const rendered = await renderToPdf(probe);
    return rendered.ok ? await pdfPageTexts(rendered.pdf) : undefined;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * A report's contents list and its page numbers, from the drawn pages. The plain report is drawn first: a contents list is
 * added only when it draws to four pages or more, and its page numbers are read from the render until they settle.
 * Without a render the report is kept as it is, with no contents list.
 */
async function withContentsNumbers(doc: DocumentModel, pictures: Map<string, PictureInfo>, first: Buffer): Promise<Buffer> {
  const headings = (doc.pages ?? []).filter((p) => p.title).map((p) => p.title as string);
  const plainTexts = await drawnPageTexts(first);
  if (!plainTexts || plainTexts.length < 4) return first;
  let bytes = (await encode(doc, pictures, headings.map(() => undefined))).bytes;
  let used: (number | undefined)[] | undefined;
  for (let pass = 0; pass < 3; pass++) {
    const texts = await drawnPageTexts(bytes);
    const found = texts ? headingPages(texts, headings) : undefined;
    if (!found || found.some((n) => n === undefined) || JSON.stringify(found) === JSON.stringify(used)) break;
    used = found;
    bytes = (await encode(doc, pictures, found)).bytes;
  }
  return bytes;
}

/** `over` is a draft this same run made: the new file takes its place when it is the same kind of file. Validate, check, write. A failed check still writes nothing: the agent gets the findings and fixes the model. */
export async function createDocument(input: unknown, folder: string, name: string, deckDrawer?: DeckDrawer, over?: string): Promise<CreateResult> {
  const valid = validateDocument(input);
  if (!valid.ok) return { ok: false, errors: valid.errors };
  const doc = valid.document;
  const report = checkDocument(doc);
  // A deck or flyer is drawn by Codesign's layouts, which check their own fit. The old slide boxes do not describe that page.
  const boxChecks = ['overlap', 'overflow', 'outside'];
  const blocking = report.findings.filter((f) => !NON_BLOCKING.includes(f.check) && !((doc.kind === 'deck' || doc.kind === 'poster') && boxChecks.includes(f.check)));
  if (blocking.length) return { ok: false, errors: blocking.map((f) => `${f.where}: ${f.check}: ${f.detail}`), report };
  const pictureErrors: string[] = [];
  const pictures = new Map<string, PictureInfo>();
  for (const page of doc.pages ?? [])
    for (const block of page.blocks) {
      if (block.type !== 'image' || pictures.has(block.path)) continue;
      const loaded = await loadPicture(block.path);
      if ('error' in loaded) pictureErrors.push(`${block.path}: ${loaded.error}`);
      else pictures.set(block.path, loaded);
    }
  if (pictureErrors.length) return { ok: false, errors: pictureErrors, report };
  const { kind, bytes: first, notes } = await encode(doc, pictures, undefined, deckDrawer);
  // A report's contents list depends on how many pages it draws, so it is decided from the render.
  const bytes = kind === 'docx' && wantsContents(doc) ? await withContentsNumbers(doc, pictures, first) : first;
  await mkdir(folder, { recursive: true });
  const replaces = over !== undefined && path.extname(over) === `.${kind}`;
  const file = replaces ? over : await freshPath(folder, safeName(name), kind);
  await writeFile(file, bytes, { flag: replaces ? 'w' : 'wx' });
  await writeFile(sidecarPath(file, 'model'), JSON.stringify(doc, null, 2), { flag: replaces ? 'w' : 'wx' });
  return { ok: true, path: file, kind, report, pictureErrors: [], notes };
}

/**
 * Changes one page of a saved document, in place: the file keeps its name and its place. The new version is written as
 * a draft in the state folder first, so a failed check leaves the file as it was. The other pages come from the saved model.
 */
export async function changePage(filePath: string, pageNumber: number, replacement: unknown): Promise<CreateResult> {
  const saved = JSON.parse(await readFile(sidecarPath(filePath, 'model'), 'utf8')) as DocumentModel;
  if (!saved.pages || pageNumber < 1 || pageNumber > saved.pages.length) return { ok: false, errors: [`there is no page ${pageNumber}`] };
  const next = structuredClone(saved);
  next.pages![pageNumber - 1] = replacement as NonNullable<DocumentModel['pages']>[number];
  const draftFolder = path.join(previewFolder(filePath), 'draft');
  const draft = await createDocument(next, draftFolder, path.basename(filePath).replace(/\.(pptx|docx|xlsx)$/, ''));
  if (!draft.ok || !draft.path || !draft.kind) return draft;
  await writeFile(filePath, await readFile(draft.path));
  await writeFile(sidecarPath(filePath, 'model'), JSON.stringify(next, null, 2));
  await rm(draftFolder, { recursive: true, force: true });
  await rm(sidecarPath(draft.path, 'model'), { force: true });
  return { ok: true, path: filePath, kind: draft.kind, report: draft.report, pictureErrors: [] };
}

export { loadDeckPictures };

/** Turns a design and a chosen format into one file to download, with the notes about what could not be kept. */
import type { Browser } from 'playwright';
import { makeZip } from '@/lib/codesign/export/zip';
import { designHtml } from '@/lib/codesign/export/html';
import { exportPdf } from '@/lib/codesign/export/pdf';
import { exportBoardImage } from '@/lib/codesign/export/raster';
import { exportPptx } from '@/lib/codesign/export/pptx';
import { readAsset } from '@/lib/codesign/store';
import type { Design } from '@/lib/codesign/types';
import { countWord, exportFileName, exportNotes, formatById, type ExportFormatId } from '@/components/codesign/export/formats';

export interface BuiltExport {
  bytes: Buffer;
  filename: string;
  mime: string;
  notes: string[];
}

const PICTURE_TYPES = /^image\/(png|jpeg|gif|webp)$/;

/** The design's pictures as data addresses, so an export needs no network. Fonts and other files are not loaded here. */
export async function loadAssetUrls(designId: string, design: Design): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [assetId, asset] of Object.entries(design.assets)) {
    if (!PICTURE_TYPES.test(asset.mime)) continue;
    const read = await readAsset(designId, assetId);
    if (read) out[assetId] = `data:${read.mime};base64,${read.bytes.toString('base64')}`;
  }
  return out;
}

/** Names that do not clash inside one ZIP: a second "Home" becomes "Home (2)". */
function uniqueNames(names: string[]): string[] {
  const seen = new Map<string, number>();
  return names.map((name) => {
    const count = (seen.get(name) ?? 0) + 1;
    seen.set(name, count);
    if (count === 1) return name;
    const dot = name.lastIndexOf('.');
    return `${name.slice(0, dot)} (${count})${name.slice(dot)}`;
  });
}

export interface BuildInput {
  design: Design;
  format: ExportFormatId;
  boardIds: string[];
  assets: Record<string, string>;
  /** A browser whose pages refuse outside requests. */
  browser: Browser;
}

export async function buildExport({ design, format, boardIds, assets, browser }: BuildInput): Promise<BuiltExport> {
  const spec = formatById(format);
  const boardName = (id: string) => design.boards.find((b) => b.id === id)?.name;
  const single = boardIds.length === 1;

  if (format === 'html') {
    return { bytes: Buffer.from(designHtml(design, boardIds, { assets, title: design.title }), 'utf8'), filename: exportFileName(design.title, spec.extension), mime: spec.mime, notes: [] };
  }

  if (format === 'pptx') {
    const { bytes, report } = await exportPptx(design, boardIds, { assets, browser });
    // PowerPoint keeps one slide size for the whole file, so boards of different sizes cannot each keep theirs.
    const sizes = new Set(boardIds.map((id) => { const b = design.boards.find((x) => x.id === id)!; return `${b.w}x${b.h}`; }));
    const sizeNote = sizes.size > 1 ? ['The boards are different sizes, but PowerPoint uses one slide size for the whole file, so some slides may be cropped or have space around them.'] : [];
    return { bytes, filename: exportFileName(design.title, spec.extension), mime: spec.mime, notes: [...sizeNote, ...exportNotes(report)] };
  }

  if (format === 'pdf') {
    const files = await exportPdf(design, boardIds, { assets, browser });
    if (files.length === 1) return { bytes: files[0]!.bytes, filename: exportFileName(design.title, 'pdf'), mime: spec.mime, notes: [] };
    // Boards of different sizes cannot share one PDF page size, so each size is its own file in one ZIP.
    // The library names each PDF after the raw title, which may hold slashes; each name is made safe here, with its boards.
    const names = uniqueNames(files.map((f) => exportFileName(design.title, 'pdf', f.boardIds.map(boardName).filter(Boolean).join(', '))));
    const zip = makeZip(files.map((f, i) => ({ name: names[i]!, bytes: f.bytes })));
    const sizes = `${countWord(files.length)} ${files.length === 1 ? 'size' : 'sizes'}`;
    return {
      bytes: zip,
      filename: exportFileName(design.title, 'zip'),
      mime: 'application/zip',
      notes: [`The boards are in ${sizes}, so each size is a separate PDF inside one ZIP file.`],
    };
  }

  // Pictures: one board is a picture; several boards are one ZIP of pictures, one per board.
  const scale = format === 'png2x' ? 2 : 1;
  if (single) {
    const id = boardIds[0]!;
    const bytes = await exportBoardImage(design, id, { format: 'png', scale, assets, browser });
    return { bytes, filename: exportFileName(design.title, 'png', boardName(id)), mime: spec.mime, notes: [] };
  }
  const pictures: Array<{ name: string; bytes: Buffer }> = [];
  const names = uniqueNames(boardIds.map((id) => exportFileName(design.title, 'png', boardName(id))));
  for (const [index, id] of boardIds.entries()) {
    const bytes = await exportBoardImage(design, id, { format: 'png', scale, assets, browser });
    pictures.push({ name: names[index]!, bytes });
  }
  return { bytes: makeZip(pictures), filename: exportFileName(design.title, 'zip'), mime: 'application/zip', notes: [] };
}


/** Turns a design and a chosen format into one file to download, with the notes about what could not be kept. */
import type { Browser } from 'playwright';
import { makeZip } from '@/lib/codesign/export/zip';
import { designHtml } from '@/lib/codesign/export/html';
import { exportPdf } from '@/lib/codesign/export/pdf';
import { exportBoardImage } from '@/lib/codesign/export/raster';
import { exportPptx } from '@/lib/codesign/export/pptx';
import { readAsset } from '@/lib/codesign/store';
import type { Design } from '@/lib/codesign/types';
import { countWord, exportFileName, exportNotes, formatById, sizeGroups, sizeSplitNote, type ExportFormatId } from '@/components/codesign/export/formats';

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

/**
 * A web page opened on a phone: it needs a viewport tag or the phone lays it out at desktop width, each board takes the phone
 * width on a narrow screen (the design's own boards are not changed; only the written page), and each element gets a real id
 * next to its data-cid so an in-page link such as #menu can reach it.
 */
export function fitToPhone(html: string): string {
  const rule = '<style>@media (max-width: 800px){section[data-board],section[data-board] > :first-child{width:100%!important;max-width:100%!important}}</style>';
  const withIds = html.replace(/data-cid="([A-Za-z0-9_-]{1,64})"/g, (match, id: string) => `id="${id}" ${match}`);
  return withIds.replace('</head>', `<meta name="viewport" content="width=device-width, initial-scale=1">${rule}</head>`);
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
    return { bytes: Buffer.from(fitToPhone(designHtml(design, boardIds, { assets, title: design.title })), 'utf8'), filename: exportFileName(design.title, spec.extension), mime: spec.mime, notes: [] };
  }

  if (format === 'pptx') {
    // PowerPoint keeps one slide size for the whole file, so boards of different sizes each get their own file in one ZIP.
    // The person is told before exporting (see the export menu); this only makes the file.
    const groups = sizeGroups(design.boards, boardIds);
    if (groups.length <= 1) {
      const { bytes, report } = await exportPptx(design, boardIds, { assets, browser });
      return { bytes, filename: exportFileName(design.title, spec.extension), mime: spec.mime, notes: exportNotes(report) };
    }
    const files: Array<{ name: string; bytes: Buffer; notes: string[] }> = [];
    for (const group of groups) {
      const { bytes, report } = await exportPptx(design, group, { assets, browser });
      files.push({ name: '', bytes, notes: exportNotes(report) });
    }
    const names = uniqueNames(groups.map((group) => exportFileName(design.title, 'pptx', group.map(boardName).filter(Boolean).join(', '))));
    const zip = makeZip(files.map((f, i) => ({ name: names[i]!, bytes: f.bytes })));
    return {
      bytes: zip,
      filename: exportFileName(design.title, 'zip'),
      mime: 'application/zip',
      notes: [sizeSplitNote('pptx', groups.length)!, ...files.flatMap((f) => f.notes)],
    };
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


/**
 * Writes a deck with pptxgenjs: real text boxes, native tables and charts, pictures at their true shape, speaker notes.
 * Positions come from layout.ts, the same boxes the checks use.
 */
import PptxGenJS from 'pptxgenjs';
import type { DocumentModel, Block, Page, SlideLayout } from './model';
import { readZip, writeZip } from './zip';
import { bulletIndent, pageBoxes, posterSize, SLIDE_H, SLIDE_W, tableColumns, type Box } from './layout';
import { fitPoster, FLYER_PAPER } from './posterFit';
import { isFigure } from './docx';
import { themeFor, type Theme } from './themes';
import { loadPicture, fitInside } from './image';

const hex = (c: string): string => c.replace('#', '');

/** The colour a box is drawn in: the theme ink unless the box asks for another tone. */
export function toneHex(theme: Theme, tone: Box['tone']): string {
  const c = theme.colors;
  const pick = tone === 'accent' ? c.accent : tone === 'muted' ? c.muted : tone === 'onAccent' ? c.onAccent : c.ink;
  return hex(pick);
}

function chartData(block: Extract<Block, { type: 'chart' }>) {
  return block.series.map((s) => ({ name: s.name, labels: block.categories, values: s.values }));
}

function writeTable(slide: PptxGenJS.Slide, block: Extract<Block, { type: 'table' }>, box: Box, theme: Theme): void {
  // Figure columns read right, and their headers sit over the figures. Rows share the box height, so a short table fills its space.
  const figureColumn = (i: number) => block.rows.length > 0 && block.rows.every((r) => isFigure(String(r[i] ?? '')));
  const align = (i: number) => (figureColumn(i) ? 'right' : 'left') as 'right' | 'left';
  const head = block.header.map((t, i) => ({ text: t, options: { bold: true, color: hex(theme.colors.onAccent), fill: { color: hex(theme.colors.accent) }, align: align(i) } }));
  const body = block.rows.map((row) => row.map((cell, i) => ({ text: String(cell), options: { color: hex(theme.colors.ink), fill: { color: hex(theme.colors.surface) }, align: align(i) } })));
  const rows = block.rows.length + 1;
  slide.addTable([head, ...body], {
    x: box.x,
    y: box.y,
    w: box.w,
    colW: tableColumns(block, box.w, box.size).widths,
    rowH: box.h / rows,
    fontFace: theme.fonts.body,
    fontSize: box.size,
    border: { type: 'solid', pt: 0.5, color: hex(theme.colors.rule) },
    valign: 'middle',
    margin: 0.08,
  });
}

function writeBlock(pptx: PptxGenJS, slide: PptxGenJS.Slide, block: Block, box: Box, theme: Theme, pictures: Map<string, { data: Buffer; type: 'png' | 'jpg'; width: number; height: number }>): void {
  const ink = toneHex(theme, box.tone);
  const base = { x: box.x, y: box.y, w: box.w, h: box.h, fontFace: theme.fonts.body, color: ink, valign: 'top' as const, margin: 0, align: box.align ?? ('left' as const) };
  switch (block.type) {
    case 'heading':
      slide.addText(block.text, { ...base, fontFace: theme.fonts.heading, fontSize: box.size, bold: true });
      return;
    case 'text':
      slide.addText(block.text, { ...base, fontSize: box.size });
      return;
    case 'quote':
      slide.addText(`\u201C${block.text}\u201D${block.by ? `\n${block.by}` : ''}`, { ...base, fontFace: theme.fonts.heading, fontSize: box.size, italic: true, align: 'center', valign: 'middle' });
      return;
    case 'bullets':
      // PowerPoint's own bullets, so a wrapped line starts under the words and the list stays a list when it is edited.
      slide.addText(
        block.items.map((t, i) => ({ text: t, options: { color: ink, fontSize: box.size, breakLine: i < block.items.length - 1, bullet: { characterCode: '2022', indent: bulletIndent(box.size) * 72 } } })),
        { ...base, fontSize: box.size },
      );
      return;
    case 'stat':
      slide.addText(
        [
          { text: block.value, options: { fontSize: box.size, bold: true, color: hex(theme.colors.accent), breakLine: true } },
          { text: block.label, options: { fontSize: theme.scale.body, color: hex(theme.colors.muted) } },
        ],
        { ...base, fontFace: theme.fonts.heading, align: 'center', valign: 'middle', fill: { color: hex(theme.colors.surface) } },
      );
      return;
    case 'table':
      writeTable(slide, block, box, theme);
      return;
    case 'chart': {
      const type = block.kind === 'line' ? pptx.ChartType.line : block.kind === 'pie' ? pptx.ChartType.pie : pptx.ChartType.bar;
      // One series is one colour; a second colour is for the point the title is about, not the series.
      const single = block.series.length === 1 && block.kind !== 'pie';
      const axisSize = Math.max(12, theme.scale.caption);
      slide.addChart(type, chartData(block), {
        x: box.x,
        y: box.y,
        w: box.w,
        h: box.h,
        showTitle: Boolean(block.title),
        title: block.title ?? '',
        titleFontFace: theme.fonts.heading,
        titleColor: ink,
        titleFontSize: theme.scale.body,
        showLegend: block.series.length > 1 || block.kind === 'pie',
        legendFontFace: theme.fonts.body,
        legendFontSize: theme.scale.caption,
        catAxisLabelFontSize: axisSize,
        catAxisLabelColor: hex(theme.colors.muted),
        valAxisLabelFontSize: axisSize,
        // Bars that carry their values need no gridlines; a chart without value labels keeps light ones.
        valGridLine: single ? { style: 'none' } : { color: hex(theme.colors.rule), size: 0.5 },
        catGridLine: { style: 'none' },
        showValue: single,
        valAxisLabelColor: hex(theme.colors.muted),
        valAxisLabelFormatCode: '#,##0',
        catAxisLabelFontFace: theme.fonts.body,
        valAxisLabelFontFace: theme.fonts.body,
        chartColors: single ? [hex(theme.colors.accent)] : [hex(theme.colors.accent), hex(theme.colors.muted), hex(theme.colors.rule), hex(theme.colors.ink)],
        barDir: 'col',
        dataLabelFontSize: axisSize,
        dataLabelColor: ink,
      });
      return;
    }
    case 'image': {
      const pic = pictures.get(block.path);
      if (!pic) return;
      const fit = fitInside(pic.width, pic.height, box.w, box.h);
      slide.addImage({ data: `${pic.type === 'png' ? 'image/png' : 'image/jpeg'};base64,${pic.data.toString('base64')}`, x: box.x, y: box.y, w: fit.w, h: fit.h, altText: block.alt });
      return;
    }
  }
}

/** Loads every picture a deck uses. A bad file is reported, not drawn. */
export async function loadDeckPictures(doc: DocumentModel): Promise<{ pictures: Map<string, { data: Buffer; type: 'png' | 'jpg'; width: number; height: number }>; errors: string[] }> {
  const pictures = new Map<string, { data: Buffer; type: 'png' | 'jpg'; width: number; height: number }>();
  const errors: string[] = [];
  for (const page of doc.pages ?? [])
    for (const block of page.blocks) {
      if (block.type !== 'image' || pictures.has(block.path)) continue;
      const loaded = await loadPicture(block.path);
      if ('error' in loaded) errors.push(`${block.path}: ${loaded.error}`);
      else pictures.set(block.path, loaded);
    }
  return { pictures, errors };
}

export async function writeDeck(doc: DocumentModel, pictures: Map<string, { data: Buffer; type: 'png' | 'jpg'; width: number; height: number }>): Promise<Buffer> {
  const theme = themeFor(doc.theme);
  const pptx = new PptxGenJS();
  // A flyer with no paper is drawn on A4 upright, not as a slide.
  const paper = doc.poster ?? (doc.kind === 'poster' ? FLYER_PAPER : undefined);
  if (paper) {
    const size = posterSize(paper);
    pptx.defineLayout({ name: 'POSTER', width: size.w, height: size.h });
    pptx.layout = 'POSTER';
  } else {
    pptx.layout = 'LAYOUT_WIDE';
  }
  pptx.title = doc.title;
  pptx.author = doc.author ?? 'Codoptic';
  pptx.company = 'Codoptic';
  const used: SlideLayout[] = [];
  (doc.pages ?? []).forEach((page: Page, i) => {
    const slide = pptx.addSlide();
    slide.background = { color: hex(theme.colors.page) };
    let boxes: Box[];
    if (paper) boxes = fitPoster(page, theme, paper).boxes;
    else {
      const laid = pageBoxes(page, i, theme, SLIDE_W, SLIDE_H, used);
      boxes = laid.boxes;
      used.push(laid.layout);
    }
    for (const box of boxes) {
      if (box.role === 'panel') {
        slide.addShape(pptx.ShapeType.rect, { x: box.x, y: box.y, w: box.w, h: box.h, fill: { color: toneHex(theme, box.tone) }, line: { color: toneHex(theme, box.tone), width: 0 } });
        continue;
      }
      if (box.role === 'step') {
        slide.addShape(pptx.ShapeType.rect, { x: box.x, y: box.y, w: box.w, h: box.h, fill: { color: toneHex(theme, 'accent') }, line: { color: toneHex(theme, 'accent'), width: 0 } });
        continue;
      }
      if (box.role === 'title') {
        slide.addText(box.text, { x: box.x, y: box.y, w: box.w, h: box.h, fontFace: theme.fonts.heading, fontSize: box.size, bold: box.bold ?? true, color: toneHex(theme, box.tone), valign: paper && box.block === undefined ? 'top' : 'bottom', margin: 0, align: box.align ?? 'left' });
        continue;
      }
      if (box.role === 'point') {
        // A point draws its own words and number; its list is not drawn again for it.
        const runs = [
          ...(box.num ? [{ text: box.num, options: { fontFace: theme.fonts.heading, fontSize: theme.scale.heading, bold: true, color: toneHex(theme, 'accent'), breakLine: true } }] : []),
          { text: box.text, options: { fontFace: theme.fonts.body, fontSize: box.size, color: toneHex(theme, box.tone), bold: box.bold } },
        ];
        slide.addText(runs, { x: box.x, y: box.y, w: box.w, h: box.h, valign: 'top', margin: 0, align: 'left' });
        continue;
      }
      if (box.block === undefined) {
        if (box.text) slide.addText(box.text, { x: box.x, y: box.y, w: box.w, h: box.h, fontFace: theme.fonts.body, fontSize: box.size, bold: box.bold, color: toneHex(theme, box.tone), align: box.align ?? 'left', valign: 'middle', margin: 0 });
        continue;
      }
      const block = page.blocks[box.block];
      if (block) writeBlock(pptx, slide, block, box, theme, pictures);
    }
    if (page.notes) slide.addNotes(page.notes);
  });
  const out = await pptx.write({ outputType: 'nodebuffer' });
  return inkBullets(Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer));
}

/** Gives each native bullet the colour of its own words: without one, some programs draw it black, which is lost on a dark theme. */
async function inkBullets(bytes: Buffer): Promise<Buffer> {
  // A deck too large for the reader's limits is kept as it is: its bullets then take the colour the program gives them.
  const entries = await readZip(bytes).catch(() => []);
  if (!entries.some((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.path) && e.data.includes('<a:buChar'))) return bytes;
  return writeZip(
    entries.map((e) => (/^ppt\/slides\/slide\d+\.xml$/.test(e.path) ? { path: e.path, data: Buffer.from(e.data.toString('utf8').replace(/<a:p>[\s\S]*?<\/a:p>/g, inkBullet), 'utf8') } : e)),
  );
}

function inkBullet(paragraph: string): string {
  if (!paragraph.includes('<a:buChar') || paragraph.includes('<a:buClr>')) return paragraph;
  const colour = /<a:rPr[^>]*>\s*<a:solidFill><a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(paragraph)?.[1];
  return colour ? paragraph.replace('<a:buSzPct', `<a:buClr><a:srgbClr val="${colour}"/></a:buClr><a:buSzPct`) : paragraph;
}

/**
 * Titles and captions, drawn as transparent PNGs by headless Chromium with the bundled fonts and the project's brand colours. Words
 * are never drawn by a picture model. The pure parts (safe areas, contrast, how words wrap and time into captions) are tested on
 * their own; the drawing is done in one browser per call and each picture is screenshot with a transparent background.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { BUNDLED_FACES, faceCss } from '../codesign/fonts';
import type { Format, Project, ShotTitle } from './types';
import {
  captionBox,
  captionHighlight,
  plateCss,
  placeY,
  safeArea,
  titleBox,
  type CaptionCue,
  type CaptionOptions,
} from './overlayRules';

// The rules live in overlayRules.ts (shared with the editor's player). Re-exported so the existing callers and tests keep working.
export { captionCues, contrastRatio, highlightFor, placeY, safeArea, titleLines, wrapWords, type CaptionCue, type CaptionOptions, type SafeArea } from './overlayRules';

type Brand = Project['brand'];

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** The bundled faces of one family, as CSS, read from the project's node_modules folder. */
export async function fontFaceCss(family: Brand['font']): Promise<string> {
  const faces = BUNDLED_FACES.filter((f) => f.family === family && f.subset === 'latin' && f.style === 'normal');
  const css: string[] = [];
  for (const face of faces) {
    try {
      const bytes = await fs.readFile(path.join(process.cwd(), 'node_modules', face.file));
      css.push(faceCss(face, `data:font/woff2;base64,${bytes.toString('base64')}`));
    } catch {
      /* a face that cannot be read is left out, and the next one is used */
    }
  }
  return css.join('\n');
}

export interface OverlayJob {
  /** Where the PNG is written. */
  file: string;
  kind: 'title' | 'caption';
  title?: { lines: string[]; place: ShotTitle['place'] };
  caption?: { cue: CaptionCue; style: CaptionOptions['style'] };
}

export interface OverlayOptions {
  format: Format;
  /** The output size; a draft uses half. */
  width: number;
  height: number;
  brand: Brand;
}

/** The page for one overlay: the frame size, the fonts, and the text laid out in the safe area, with the shared box rules. */
export function overlayHtml(job: OverlayJob, opts: OverlayOptions, fontCss: string): string {
  const a = safeArea(opts.format);
  const { width: W, height: H, brand } = opts;
  const family = `'${brand.font}', sans-serif`;
  const plate = plateCss(brand);
  const base = `html,body{margin:0;background:transparent;}
.stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;font-family:${family};}
.box{position:absolute;left:${a.left * W}px;right:${a.right * W}px;}`;
  if (job.kind === 'title' && job.title) {
    const t = titleBox();
    const y = placeY(job.title.place, opts.format) * H;
    const text = job.title.lines.map((l) => escapeHtml(l)).join('<br>');
    return `<!doctype html><html><head><meta charset="utf-8"><style>${fontCss}\n${base}
.title{top:${y}px;transform:translateY(-50%);text-align:center;color:${brand.paper};font-weight:800;line-height:${t.lineHeight};letter-spacing:-0.01em;}
.plate{display:inline-block;background:${plate};border-radius:${Math.round(W * t.radiusShare)}px;padding:${Math.round(W * t.padYShare)}px ${Math.round(W * t.padXShare)}px;font-size:${Math.round(H * t.typeShareOfHeight)}px;}
</style></head><body><div class="stage"><div class="box title" id="t"><span class="plate" id="p">${text}</span></div></div></body></html>`;
  }
  if (job.kind === 'caption' && job.caption) {
    const cue = job.caption.cue;
    const style = job.caption.style;
    const box = captionBox(opts.format, style);
    const size = Math.round(Math.min(W, H) * box.typeShare);
    const hi = captionHighlight(brand);
    let index = 0;
    const lines = cue.lines
      .map((line) => `<div>${line.map((w) => {
        const mine = index++;
        const on = style === 'karaoke' && cue.hi === mine;
        return `<span style="${on ? `color:${hi};` : ''}">${escapeHtml(w)}</span>`;
      }).join(' ')}</div>`)
      .join('');
    const bottom = box.bottomShare * H;
    return `<!doctype html><html><head><meta charset="utf-8"><style>${fontCss}\n${base}
.caption{bottom:${bottom}px;text-align:center;color:${brand.paper};font-weight:${box.weight};line-height:${box.lineHeight};}
.plate{display:inline-block;background:${plate};border-radius:${Math.round(W * box.radiusShare)}px;padding:${Math.round(size * box.padY)}px ${Math.round(size * box.padX)}px;font-size:${size}px;}
</style></head><body><div class="stage"><div class="box caption" style="position:absolute;bottom:${bottom}px"><span class="plate">${lines}</span></div></div></body></html>`;
  }
  throw new Error('An overlay needs a title or a caption.');
}

/**
 * Draws each overlay as a transparent PNG of the full frame. One browser is opened for the whole list, and it is closed again. A
 * title is shrunk until its text fits in the safe area.
 */
export async function drawOverlays(jobs: OverlayJob[], opts: OverlayOptions): Promise<string[]> {
  if (jobs.length === 0) return [];
  const { openBrowser, closeBrowser, takePicture } = await import('../codesign/look/draw');
  const css = await fontFaceCss(opts.brand.font);
  const browser = await openBrowser();
  try {
    const page = await browser.newPage({ viewport: { width: opts.width, height: opts.height }, deviceScaleFactor: 1 });
    for (const job of jobs) {
      await page.setContent(overlayHtml(job, opts, css), { waitUntil: 'load' });
      await page.evaluate(() => document.fonts.ready);
      if (job.kind === 'title') {
        await page.evaluate(() => {
          const plate = document.getElementById('p');
          if (!plate) return;
          const maxW = window.innerWidth * (1 - 0.2);
          let size = parseFloat(getComputedStyle(plate).fontSize);
          while (size > 14 && (plate.getBoundingClientRect().width > maxW || plate.getBoundingClientRect().height > window.innerHeight * 0.4)) {
            size -= 2;
            plate.style.fontSize = `${size}px`;
          }
        });
      }
      await takePicture(page, { path: job.file, omitBackground: true, type: 'png', clip: { x: 0, y: 0, width: opts.width, height: opts.height } });
    }
    await page.close();
  } finally {
    await closeBrowser(browser);
  }
  return jobs.map((j) => j.file);
}

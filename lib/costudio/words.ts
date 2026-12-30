/**
 * Titles and captions, drawn as transparent PNGs by headless Chromium with the bundled fonts and the project's brand colours. Words
 * are never drawn by a picture model. The pure parts (safe areas, contrast, how words wrap and time into captions) are tested on
 * their own; the drawing is done in one browser per call and each picture is screenshot with a transparent background.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { BUNDLED_FACES, faceCss } from '../codesign/fonts';
import type { Format, Project, ShotTitle } from './types';

type Brand = Project['brand'];
import type { WordTime } from './voice';

export interface SafeArea { left: number; right: number; top: number; bottom: number }

/** Fractions of the frame that a title or caption may use. 9:16 keeps clear of the lower fifth and the right edge, where apps draw buttons. */
export function safeArea(format: Format): SafeArea {
  if (format === '9:16') return { left: 0.08, right: 0.12, top: 0.08, bottom: 0.78 };
  if (format === '4:5') return { left: 0.07, right: 0.07, top: 0.06, bottom: 0.88 };
  return { left: 0.06, right: 0.06, top: 0.06, bottom: 0.9 };
}

/** The centre height of a title, as a fraction of the frame, for each place. */
export function placeY(place: ShotTitle['place'], format: Format): number {
  const a = safeArea(format);
  if (place === 'upper') return a.top + 0.18;
  if (place === 'lower') return Math.min(a.bottom - 0.2, 0.62);
  return 0.5;
}

/** WCAG contrast ratio of two #rrggbb colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}
function luminance(hex: string): number {
  const n = parseInt(hex.replace('#', '').slice(0, 6), 16);
  const channel = (v: number) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255);
}

/** The karaoke colour for the word being said: the accent when it reads on the plate, else the fallback. */
export function highlightFor(accent: string, plate: string, fallback: string): string {
  return contrastRatio(accent, plate) >= 4.5 ? accent : fallback;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Breaks words into lines no wider than maxChars. A single word longer than that gets a line to itself. */
export function wrapWords(words: string[], maxChars: number): string[][] {
  const lines: string[][] = [];
  let line: string[] = [];
  let width = 0;
  for (const w of words) {
    const next = line.length === 0 ? w.length : width + 1 + w.length;
    if (line.length > 0 && next > maxChars) {
      lines.push(line);
      line = [w];
      width = w.length;
    } else {
      line.push(w);
      width = next;
    }
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

/** A title's lines. The picture shrinks the type until it fits in three lines (see drawOverlays). */
export function titleLines(text: string, maxChars = 30): string[] {
  return wrapWords(text.trim().split(/\s+/).filter(Boolean), maxChars).map((l) => l.join(' '));
}

export interface CaptionCue {
  start: number;
  end: number;
  /** Two lines at most; each line is its words. */
  lines: string[][];
  /** The index, counted over all the words in the cue, of the word being said. Null when no word is marked. */
  hi: number | null;
}

export interface CaptionOptions {
  style: 'plain' | 'bold' | 'karaoke';
  /** The most letters on a line. */
  maxChars: number;
  /** How long a caption stays after its last word, in seconds. */
  holdSeconds: number;
}

/**
 * Makes the caption cues for a shot. A plain or bold caption holds two lines at most; the next two lines follow as a new cue. A
 * karaoke caption is one cue per word, so the word being said is marked. A cue is never empty of time.
 */
export function captionCues(words: WordTime[], opts: CaptionOptions): CaptionCue[] {
  if (words.length === 0) return [];
  const groups: { words: WordTime[]; lines: string[][] }[] = [];
  let current: { words: WordTime[]; lines: string[][] } = { words: [], lines: [] };
  for (const w of words) {
    const trial = wrapWords([...current.words.map((x) => x.text), w.text], opts.maxChars);
    if (current.words.length > 0 && trial.length > 2) {
      groups.push(current);
      current = { words: [], lines: [] };
    }
    current.words.push(w);
    current.lines = wrapWords(current.words.map((x) => x.text), opts.maxChars);
  }
  if (current.words.length > 0) groups.push(current);

  const cues: CaptionCue[] = [];
  let flat = 0;
  for (const g of groups) {
    const groupEnd = Math.max(...g.words.map((w) => w.end)) + opts.holdSeconds;
    const groupStart = g.words[0]?.start ?? 0;
    if (opts.style !== 'karaoke') {
      cues.push({ start: groupStart, end: Math.max(groupEnd, groupStart + 0.5), lines: g.lines, hi: null });
    } else {
      g.words.forEach((w, i) => {
        const next = g.words[i + 1];
        const end = next ? next.start : groupEnd;
        cues.push({ start: w.start, end: Math.max(end, w.start + 0.2), lines: g.lines, hi: flat + i });
      });
    }
    flat += g.words.length;
  }
  return cues;
}

/** The plate behind a caption or title: the ink colour at a strength that keeps the paper colour readable on a light picture. */
export function plateCss(brand: Brand): string {
  const n = parseInt(brand.ink.replace('#', '').slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},0.72)`;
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

/** The page for one overlay: the frame size, the fonts, and the text laid out in the safe area. */
export function overlayHtml(job: OverlayJob, opts: OverlayOptions, fontCss: string): string {
  const a = safeArea(opts.format);
  const { width: W, height: H, brand } = opts;
  const family = `'${brand.font}', sans-serif`;
  const plate = plateCss(brand);
  const base = `html,body{margin:0;background:transparent;}
.stage{position:relative;width:${W}px;height:${H}px;overflow:hidden;font-family:${family};}
.box{position:absolute;left:${a.left * W}px;right:${a.right * W}px;}`;
  if (job.kind === 'title' && job.title) {
    const y = placeY(job.title.place, opts.format) * H;
    const text = job.title.lines.map((l) => escapeHtml(l)).join('<br>');
    return `<!doctype html><html><head><meta charset="utf-8"><style>${fontCss}\n${base}
.title{top:${y}px;transform:translateY(-50%);text-align:center;color:${brand.paper};font-weight:800;line-height:1.08;letter-spacing:-0.01em;}
.plate{display:inline-block;background:${plate};border-radius:${Math.round(W * 0.012)}px;padding:${Math.round(W * 0.02)}px ${Math.round(W * 0.03)}px;font-size:${Math.round(H * 0.075)}px;}
</style></head><body><div class="stage"><div class="box title" id="t"><span class="plate" id="p">${text}</span></div></div></body></html>`;
  }
  if (job.kind === 'caption' && job.caption) {
    const cue = job.caption.cue;
    const style = job.caption.style;
    const weight = style === 'plain' ? 500 : 800;
    const size = Math.round(Math.min(W, H) * (opts.format === '9:16' ? 0.058 : 0.046));
    const hi = highlightFor(brand.accent, plateSolid(brand), brand.paper);
    let index = 0;
    const lines = cue.lines
      .map((line) => `<div>${line.map((w) => {
        const mine = index++;
        const on = style === 'karaoke' && cue.hi === mine;
        return `<span style="${on ? `color:${hi};` : ''}">${escapeHtml(w)}</span>`;
      }).join(' ')}</div>`)
      .join('');
    const bottom = (1 - a.bottom) * H;
    return `<!doctype html><html><head><meta charset="utf-8"><style>${fontCss}\n${base}
.caption{bottom:${bottom}px;text-align:center;color:${brand.paper};font-weight:${weight};line-height:1.25;}
.plate{display:inline-block;background:${plate};border-radius:${Math.round(W * 0.01)}px;padding:${Math.round(size * 0.3)}px ${Math.round(size * 0.6)}px;font-size:${size}px;}
</style></head><body><div class="stage"><div class="box caption" style="position:absolute;bottom:${bottom}px"><span class="plate">${lines}</span></div></div></body></html>`;
  }
  throw new Error('An overlay needs a title or a caption.');
}

/** The plate colour as a solid colour, for the contrast check of the karaoke highlight. */
function plateSolid(brand: Brand): string {
  return brand.ink;
}

/**
 * Draws each overlay as a transparent PNG of the full frame. One browser is opened for the whole list, and it is closed again. A
 * title is shrunk until its text fits in the safe area.
 */
export async function drawOverlays(jobs: OverlayJob[], opts: OverlayOptions): Promise<string[]> {
  if (jobs.length === 0) return [];
  const { openBrowser, closeBrowser } = await import('../codesign/look/draw');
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
      await page.screenshot({ path: job.file, omitBackground: true, type: 'png', clip: { x: 0, y: 0, width: opts.width, height: opts.height } });
    }
    await page.close();
  } finally {
    await closeBrowser(browser);
  }
  return jobs.map((j) => j.file);
}

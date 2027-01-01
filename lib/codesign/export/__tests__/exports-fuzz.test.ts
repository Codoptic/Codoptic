import { describe, expect, it } from 'vitest';
import { closeBrowser, openBrowser } from '../../look/draw';
import { newDesign } from '../../template';
import type { Design, DesignElement, DesignNode } from '../../types';
import { exportWord } from '../docx';
import { exportBoardSvg } from '../svg';
import { readZip } from '../zip';

/** A small seeded generator, so a failure can be replayed with the same seed. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TAGS = ['div', 'p', 'span', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'table', 'tr', 'td', 'th', 'a', 'strong', 'em', 'code', 'section', 'img', 'svg', 'label'] as const;
const WORDS = ['plan', 'Tom & Jo', 'a < b', '"quoted"', "it's", 'ŝtrange', 'مرحبا', 'x\u00a0y', 'line', 'north', 'sales', '100%', 'end'];
const PHRASING = new Set(['p', 'h1', 'h2', 'h3', 'span', 'a', 'strong', 'em', 'code', 'label']);
const BLOCK = new Set(['div', 'p', 'h1', 'h2', 'h3', 'ul', 'ol', 'li', 'table', 'tr', 'td', 'th', 'section']);
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

interface Built {
  design: Design;
  assets: Record<string, string>;
  shown: string[];
  hidden: string[];
}

export function randomBoard(seed: number): Built {
  const r = rng(seed);
  const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const shown: string[] = [];
  const hidden: string[] = [];
  let counter = 0;
  const style = (): Record<string, string> => {
    const s: Record<string, string> = {};
    if (r() < 0.4) s['font-size'] = `${pick([12, 16, 22, 30, 44])}px`;
    if (r() < 0.3) s.color = pick(['rgb(20, 20, 20)', 'rgb(230, 237, 243)', '#3DDC97', 'oklch(0.6 0.2 250)']);
    if (r() < 0.3) s['background-color'] = pick(['rgb(240, 240, 240)', 'rgba(10, 20, 30, 0.4)', 'navy']);
    if (r() < 0.15) s.opacity = pick(['0', '0.3', '0.7']);
    if (r() < 0.15) s.transform = pick(['rotate(30deg)', 'scale(0.5)', 'rotate(-12deg)']);
    if (r() < 0.2) s['text-decoration'] = pick(['underline', 'line-through']);
    if (r() < 0.2) s.overflow = 'hidden';
    if (r() < 0.2) s['border-width'] = '2px';
    if (r() < 0.2) s['border-style'] = pick(['solid', 'dashed', 'dotted']);
    if (r() < 0.2) s['border-color'] = 'rgb(200, 0, 0)';
    if (r() < 0.2) s.direction = pick(['rtl', 'ltr']);
    if (r() < 0.2) s['letter-spacing'] = '2px';
    if (r() < 0.3) { s.position = 'absolute'; s.left = `${Math.floor(r() * 300)}px`; s.top = `${Math.floor(r() * 300)}px`; }
    if (r() < 0.2) s.width = `${40 + Math.floor(r() * 300)}px`;
    if (r() < 0.2) s.height = `${20 + Math.floor(r() * 200)}px`;
    return s;
  };
  // Words under a hidden element are hidden too: they must not reach either file.
  const text = (inHidden: boolean): DesignNode => {
    const word = pick(WORDS);
    // Each token has a closing mark, so one token is never a piece of another.
    const token = `Q${seed}Q${counter++}Q`;
    (inHidden ? hidden : shown).push(token);
    return { text: `${token} ${word}` };
  };
  const node = (depth: number, inHidden = false, parentTag = 'div'): DesignNode => {
    const hide = inHidden || r() < 0.08;
    let tag = pick(TAGS);
    // A block inside a phrasing or heading parent is invalid HTML: the parser moves it and its neighbours out of a hidden parent,
    // so such a child is made a span. That parser behaviour is a separate finding, not what this test measures.
    if (PHRASING.has(parentTag) && BLOCK.has(tag)) tag = 'span';
    // Table cells and list items sit in their valid parents, as a design made by hand would have them. A stray cell tag is
    // dropped by the HTML parser, and with it its hidden mark; that case is a separate finding, not this test.
    if (tag === 'li' || tag === 'tr' || tag === 'td' || tag === 'th') {
      // Only a row gets a cell here: an unused cell would record a word that is never drawn.
      const rowCell = (): DesignElement => ({ id: `n${counter++}`, tag: 'td', style: {}, children: [text(hide)] });
      const inner: DesignElement = { id: `n${counter++}`, tag, style: style(), children: tag === 'tr' ? [rowCell()] : [text(hide)] };
      if (hide) inner.hidden = true;
      if (tag === 'li') return { id: `n${counter++}`, tag: 'ul', style: {}, children: [inner] } as DesignElement;
      const row: DesignElement = tag === 'tr' ? inner : { id: `n${counter++}`, tag: 'tr', style: {}, children: [inner] };
      return { id: `n${counter++}`, tag: 'table', style: {}, children: [{ id: `n${counter++}`, tag: 'tbody', style: {}, children: [row] }] } as DesignElement;
    }
    if (tag === 'img') return { id: `n${counter++}`, tag, style: style(), attrs: { src: 'asset:pic', alt: `picture ${counter}` }, children: [] } as DesignElement;
    if (tag === 'svg') return { id: `n${counter++}`, tag, style: { width: '60px', height: '40px' }, attrs: { viewBox: '0 0 10 10' }, children: [{ id: `p${counter++}`, tag: 'path', style: { fill: 'rgb(200, 0, 0)' }, attrs: { d: 'M0 0L10 10L0 10Z' }, children: [] }] } as DesignElement;
    // A list or table holds only its items and rows, so its words sit in the cells and items.
    if (tag === 'ul' || tag === 'ol') {
      const li: DesignElement = { id: `n${counter++}`, tag: 'li', style: style(), children: [text(hide)] };
      if (hide) li.hidden = true;
      return { id: `n${counter++}`, tag, style: style(), children: [li] } as DesignElement;
    }
    if (tag === 'table') {
      const td: DesignElement = { id: `n${counter++}`, tag: 'td', style: style(), children: [text(hide)] };
      if (hide) td.hidden = true;
      return { id: `n${counter++}`, tag, style: style(), children: [{ id: `n${counter++}`, tag: 'tbody', style: {}, children: [{ id: `n${counter++}`, tag: 'tr', style: {}, children: [td] }] }] } as DesignElement;
    }
    const children: DesignNode[] = [];
    const n = depth > 2 ? 1 : 1 + Math.floor(r() * 3);
    for (let i = 0; i < n; i++) children.push(depth < 3 && r() < 0.5 ? node(depth + 1, hide, tag) : text(hide));
    const el: DesignElement = { id: `n${counter++}`, tag, style: style(), children };
    if (hide) el.hidden = true;
    return el;
  };
  const design = newDesign(`fz${String(seed).padStart(6, '0')}0123`.slice(0, 16), `Fuzz ${seed}`, 'screen', 0);
  const board = design.boards[0]!;
  board.w = 600;
  board.h = 400;
  board.root.style = { width: '600px', height: '400px', position: 'relative', overflow: 'hidden', 'box-sizing': 'border-box' };
  board.root.children = Array.from({ length: 1 + Math.floor(r() * 5) }, () => node(0));
  return { design, assets: { pic: PNG }, shown, hidden };
}

async function checkXml(docs: string[]): Promise<{ bad: number[] }> {
  const browser = await openBrowser();
  try {
    const page = await browser.newPage();
    const bad = (await page.evaluate((list: string[]) => {
      const out: number[] = [];
      list.forEach((x, i) => {
        const doc = new DOMParser().parseFromString(x, 'application/xml');
        if (doc.querySelector('parsererror')) out.push(i);
      });
      return out;
    }, docs)) as number[];
    await page.close();
    return { bad };
  } finally {
    await closeBrowser(browser);
  }
}

describe('exports of random boards never throw and always write valid files', () => {
  it('200 seeded boards: Word and SVG are valid XML, and hidden text stays out', async () => {
    const browser = await openBrowser();
    const failures: string[] = [];
    const xmlToCheck: string[] = [];
    let words = 0;
    try {
      for (let seed = 1; seed <= 200; seed++) {
        const built = randomBoard(seed);
        const id = built.design.boards[0]!.id;
        try {
          const { bytes } = await exportWord(built.design, [id], built.assets);
          const xml = readZip(bytes).find((f) => f.name === 'word/document.xml')?.bytes.toString('utf8') ?? '';
          xmlToCheck.push(xml);
          for (const token of built.shown) if (!xml.includes(token)) failures.push(`seed ${seed}: shown word ${token} is missing from the Word file`);
          for (const token of built.hidden) if (xml.includes(token)) failures.push(`seed ${seed}: hidden word ${token} is in the Word file`);
          words += built.shown.length;
        } catch (err) {
          failures.push(`seed ${seed}: Word threw ${(err as Error).message}`);
        }
        try {
          const { svg } = await exportBoardSvg(built.design, id, built.assets, browser);
          xmlToCheck.push(svg);
          for (const token of built.hidden) {
            const at = svg.indexOf(token);
            if (at >= 0) failures.push(`seed ${seed}: hidden word ${token} is in the SVG near ${JSON.stringify(svg.slice(Math.max(0, at - 120), at + 20))}`);
          }
        } catch (err) {
          failures.push(`seed ${seed}: SVG threw ${(err as Error).message}`);
        }
      }
    } finally {
      await closeBrowser(browser);
    }
    expect(failures).toEqual([]);
    // Every Word document and SVG is well-formed XML, checked by the XML parser of a browser page.
    expect(xmlToCheck.length).toBeGreaterThan(300);
    expect(words).toBeGreaterThan(0);
    const xmlOk = await checkXml(xmlToCheck);
    expect(xmlOk.bad).toEqual([]);
  }, 600_000);
});

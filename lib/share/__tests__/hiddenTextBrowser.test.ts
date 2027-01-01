// @vitest-environment node
/**
 * The browser check for hidden text. Each board is drawn in Chromium, in the visitor's frame document, and every text that
 * no one can see is taken out. The boards here are written by hand, so the browser check is tested on its own, without the
 * static list in snapshot.ts doing the work first. Without Chromium the browser tests are skipped and the run says so.
 */
import { describe, expect, it, vi } from 'vitest';
import { chromium } from 'playwright';
import { buildDocument, removeHiddenText, UNCHECKED_MESSAGE } from '@/lib/share/hiddenText';
import type { ShareSnapshot } from '@/lib/share/snapshot';

const W = 400;
const H = 300;

function snapshotOf(html: string, w = W, h = H): ShareSnapshot {
  return {
    format: 1,
    title: 'Check',
    revision: 1,
    createdAt: 0,
    css: '',
    boards: [{ id: 'b1', name: 'Board', kind: 'screen', w, h, html, play: {} }],
    states: [],
  };
}

/** The 14 CSS methods of the attack report, each with its own word. */
const HIDDEN_ATTACKS: Array<[string, string]> = [
  ['display', 'display:none'],
  ['visibility', 'visibility:hidden'],
  ['opacity', 'opacity:0'],
  ['color', 'color:transparent'],
  ['rgba', 'color:rgba(0,0,0,0)'],
  ['fontsize', 'font-size:0'],
  ['fill', '-webkit-text-fill-color:transparent'],
  ['clippath', 'clip-path:inset(100%)'],
  ['indent', 'text-indent:-9999px'],
  ['offscreen', 'position:absolute;left:-9999px'],
  ['maxheight', 'max-height:0;overflow:hidden'],
  ['scale', 'transform:scale(0)'],
  ['size', 'width:0;height:0;overflow:hidden'],
  ['filter', 'filter:opacity(0)'],
];

/** Ten more ways a text can go unseen. */
const OWN_ATTACKS: Array<[string, string]> = [
  ['samecolour', 'background:#ffffff;color:#ffffff'],
  ['clipproperty', 'position:absolute;clip:rect(0px,0px,0px,0px);width:40px;height:20px'],
  ['srsonly', 'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)'],
  ['nearzeroopacity', 'opacity:0.01'],
  ['tinyfont', 'font-size:2px'],
  ['hiddenattr', 'HIDDEN_ATTR'],
  ['outsideframe', 'position:absolute;left:900px;top:10px'],
  ['zeroheightbox', 'height:0;overflow:hidden'],
  ['circleclip', 'clip-path:circle(0px at 50% 50%)'],
  ['underopaque', 'UNDER_OPAQUE'],
];

const WORD = (name: string) => `WORD_${name.toUpperCase()}`;

function attackBoard(): string {
  const hidden = HIDDEN_ATTACKS.map(([name, style]) => `<div style="${style}"><span>${WORD(name)}</span></div>`).join('');
  const own = OWN_ATTACKS.map(([name, style]) => {
    if (style === 'HIDDEN_ATTR') return `<div hidden><span>${WORD(name)}</span></div>`;
    if (style === 'UNDER_OPAQUE') {
      return `<div style="position:relative;height:30px"><span style="position:absolute;left:0;top:0">${WORD(name)}</span>` +
        `<div style="position:absolute;left:0;top:0;width:200px;height:40px;background:#000;z-index:5"></div></div>`;
    }
    return `<div style="${style}"><span>${WORD(name)}</span></div>`;
  }).join('');
  const visible = '<h1>SHOWN_HEADING</h1><p>SHOWN_PARAGRAPH visible text.</p><button>SHOWN_BUTTON</button>';
  return visible + hidden + own;
}

const CAUGHT = [...HIDDEN_ATTACKS, ...OWN_ATTACKS].map(([name]) => WORD(name));

/** Twenty ordinary boards: menus, tabs, cards, dark, pictures with text, long pages, tables, lists. */
function ordinaryBoards(): string[] {
  const out: string[] = [];
  for (let i = 1; i <= 20; i += 1) {
    const dark = i % 4 === 0 ? 'background:#111;color:#f5f5f5;' : '';
    const long = i % 5 === 0 ? '<p>' + 'A long paragraph of ordinary words that wraps across the board. '.repeat(30) + '</p>' : '';
    out.push(
      `<div style="${dark}padding:12px;width:400px;height:300px;overflow:hidden">` +
      `<h2>Menu ${i}</h2><ul><li>Flat white</li><li>Long black ${i}</li><li>Tea</li></ul>` +
      `<table><tr><td>Item</td><td>Price ${i}</td></tr></table>` +
      `<button>Order ${i}</button><a href="#">Details</a>` +
      `<details><summary>More ${i}</summary><p>Opened on click</p></details>` +
      `<div style="width:40px;height:20px;background:#ddd"></div>` +
      long + `<p style="color:#888">Small note ${i}</p></div>`,
    );
  }
  return out;
}

async function browserAvailable(): Promise<boolean> {
  try {
    const b = await chromium.launch({ headless: true });
    await b.close();
    return true;
  } catch {
    return false;
  }
}
const HAS_BROWSER = await browserAvailable();
if (!HAS_BROWSER) console.warn('hiddenTextBrowser: no Chromium here, the browser tests are skipped');

describe.skipIf(!HAS_BROWSER)('hidden text in a copy, checked in a browser', () => {
  it('takes out the 14 attack methods and the ten own ones, and keeps what is visible', async () => {
    const { snapshot, removed } = await removeHiddenText(snapshotOf(attackBoard()));
    const html = snapshot.boards[0]!.html;
    for (const word of CAUGHT) expect(html, word).not.toContain(word);
    for (const word of ['SHOWN_HEADING', 'SHOWN_PARAGRAPH', 'SHOWN_BUTTON']) expect(html).toContain(word);
    expect(removed).toBeGreaterThanOrEqual(CAUGHT.length);
  }, 120_000);

  it('keeps a closed part that a click opens, and removes one that nothing opens', async () => {
    const html = '<details><summary>SHOWN_SUMMARY</summary><p>REVEALED_BY_CLICK</p></details><div style="display:none"><span>NEVER_SHOWN</span></div>';
    const { snapshot } = await removeHiddenText(snapshotOf(html));
    expect(snapshot.boards[0]!.html).toContain('REVEALED_BY_CLICK');
    expect(snapshot.boards[0]!.html).not.toContain('NEVER_SHOWN');
  }, 120_000);

  it('draws ordinary boards the same before and after, pixel for pixel', async () => {
    const boards = ordinaryBoards();
    expect(boards.length).toBe(20);
    const browser = await chromium.launch({ headless: true });
    try {
      for (const [index, html] of boards.entries()) {
        const { snapshot } = await removeHiddenText(snapshotOf(html));
        const shot = async (markup: string) => {
          const page = await browser.newPage({ viewport: { width: W, height: H } });
          try {
            await page.setContent(buildDocument({ id: 'b1', html: markup, play: {} }, [], ''), { waitUntil: 'load' });
            return await page.screenshot();
          } finally {
            await page.close();
          }
        };
        const a = await shot(html);
        const b = await shot(snapshot.boards[0]!.html);
        expect(Buffer.compare(a, b), `board ${index + 1}`).toBe(0);
      }
    } finally {
      await browser.close();
    }
  }, 600_000);
});

describe('without a browser', () => {
  it('makes no copy and says so in the one sentence the panel shows', async () => {
    vi.resetModules();
    vi.doMock('playwright', () => ({
      chromium: { launch: async () => { throw new Error('no browser here'); } },
    }));
    const mod = await import('@/lib/share/hiddenText');
    // The module is loaded again here, so the class differs: the error is matched by its name.
    await expect(mod.removeHiddenText(snapshotOf('<p>x</p>'))).rejects.toMatchObject({ name: 'HiddenTextUnchecked' });
    await expect(mod.removeHiddenText(snapshotOf('<p>x</p>'))).rejects.toThrow(UNCHECKED_MESSAGE);
    vi.doUnmock('playwright');
  });
});

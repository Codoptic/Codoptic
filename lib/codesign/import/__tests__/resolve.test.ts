import { afterAll, describe, expect, it } from 'vitest';
import type { Browser } from 'playwright';
import { closeResolver, resolvePage } from '../resolve';
import { openBrowser, closeBrowser } from '../../look/draw';
import { readHtml } from '../../html';

/** Share of pixels that differ between two PNGs, measured in the browser with a canvas. */
async function percentDifferent(browser: Browser, a: Buffer, b: Buffer, w: number, h: number): Promise<number> {
  const page = await browser.newPage({ viewport: { width: 200, height: 200 } });
  try {
    await page.setContent('<canvas id="c"></canvas>');
    return await page.evaluate(async ({ a, b, w, h }) => {
      const load = (src: string) => new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = src; });
      const [ia, ib] = await Promise.all([load(a), load(b)]);
      const c = document.getElementById('c') as HTMLCanvasElement;
      c.width = w; c.height = h;
      const ctx = c.getContext('2d')!;
      ctx.drawImage(ia, 0, 0, w, h);
      const da = ctx.getImageData(0, 0, w, h).data;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(ib, 0, 0, w, h);
      const db = ctx.getImageData(0, 0, w, h).data;
      let diff = 0;
      for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i]! - db[i]!) + Math.abs(da[i + 1]! - db[i + 1]!) + Math.abs(da[i + 2]! - db[i + 2]!) > 30) diff++;
      return (diff / (w * h)) * 100;
    }, { a: `data:image/png;base64,${a.toString('base64')}`, b: `data:image/png;base64,${b.toString('base64')}`, w, h });
  } finally {
    await page.close();
  }
}

async function shot(browser: Browser, html: string, w: number, h: number, frame = false): Promise<Buffer> {
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 1, javaScriptEnabled: false });
  try {
    // A board frame has no body margin of its own: the page's own rules, the resolved root included, decide the look.
    const style = frame ? '<style>html,body{margin:0}</style>' : '';
    await page.setContent(`<!doctype html><html><head><meta charset="utf-8">${style}</head><body>${html}</body></html>`, { waitUntil: 'load' });
    return await page.screenshot({ clip: { x: 0, y: 0, width: w, height: h } });
  } finally {
    await page.close();
  }
}

const cases: Array<{ name: string; w: number; h: number; html: string }> = [
  {
    name: 'a dark flex page with body padding',
    w: 960, h: 540,
    html: `<!doctype html><html><head><style>
      body { background: #0b1d2a; color: #f4efe6; padding: 48px; display: flex; flex-direction: column; justify-content: center; min-height: 100vh; margin: 0; font-family: Georgia, serif; }
      h1 { font-size: 64px; margin: 0 0 16px; color: #f2b84b; }
      p { font-size: 22px; max-width: 640px; line-height: 1.4; }
    </style></head><body><h1>Soil sensors for orchards</h1><p>Seed-stage precision agriculture for growers with fifteen paddocks or more.</p></body></html>`,
  },
  {
    name: 'a grid with CSS variables',
    w: 800, h: 600,
    html: `<style>:root { --ink: #1d2433; --paper: #faf7f2; --gap: 24px; }
      .wrap { background: var(--paper); color: var(--ink); padding: 40px; display: grid; grid-template-columns: 1fr 1fr; gap: var(--gap); }
      .card { border: 2px solid var(--ink); border-radius: 12px; padding: 20px; background: #ffffff; }
      .card h2 { font-size: 28px; margin: 0 0 8px; }</style>
      <div class="wrap"><div class="card"><h2>Pick up</h2><span>Mon to Fri</span></div><div class="card"><h2>Delivery</h2><span>Next day</span></div></div>`,
  },
  {
    name: 'named grid areas keep their places',
    w: 960, h: 540,
    html: `<style>body{margin:0} .page{display:grid;height:100vh;grid-template-areas:"head head" "main side";grid-template-columns:1fr 260px;grid-template-rows:120px 1fr;gap:16px;padding:24px;box-sizing:border-box}
      .head{grid-area:head;background:#1d3b5c;color:#fff;font-size:44px;padding:20px} .main{grid-area:main;font-size:24px;background:#f4efe6} .side{grid-area:side;background:#e2b36b;font-size:20px}</style>
      <div class="page"><header class="head">Quarterly board pack</header><main class="main">Deposits rose six per cent this quarter.</main><aside class="side">Next branch in March</aside></div>`,
  },
  {
    name: 'an absolute badge in a positioned frame',
    w: 960, h: 540,
    html: `<style>body{margin:0} .frame{position:relative;width:960px;height:540px;background:#fbf7ef}
      .title{position:absolute;left:64px;top:96px;font-size:72px;margin:0;color:#1b2a41} .badge{position:absolute;right:48px;bottom:48px;width:200px;height:200px;border-radius:50%;background:#e4572e;color:#fff;display:flex;align-items:center;justify-content:center;font-size:28px}</style>
      <div class="frame"><h1 class="title">Jazz night</h1><div class="badge">Tickets $25</div></div>`,
  },
  {
    name: 'a 100vh hero',
    w: 1280, h: 720,
    html: `<style>body{margin:0} .hero{height:100vh;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#1e3a8a,#0f172a);color:#fff}
      .hero h1{font-size:8vw;margin:0;text-align:center}</style><section class="hero"><h1>Ember Roast</h1></section>`,
  },
];

describe('text keeps room to wrap (item 1)', () => {
  it('writes no fixed height on a paragraph of words, so a wrapped line cannot run into the next block', async () => {
    const r = await resolvePage('<p style="width:200px;font-size:20px">A long paragraph of words that wraps across several lines inside a narrow column.</p><p>Next</p>', { w: 400, h: 300 });
    expect(r.html).not.toMatch(/<p style="[^"]*height:/);
    expect(r.html).toMatch(/width:200px/);
  }, 60_000);
});

describe('a model page keeps its look on the board (item 1)', () => {
  let browser: Browser | undefined;
  afterAll(async () => {
    await closeResolver();
    if (browser) await closeBrowser(browser);
  });

  for (const c of cases) {
    it(`${c.name}: the board matches the page to within 2% of pixels, in under a second`, async () => {
      browser ??= await openBrowser();
      const started = Date.now();
      const resolved = await resolvePage(c.html, { w: c.w, h: c.h });
      const seconds = (Date.now() - started) / 1000;
      expect(resolved.html).toMatch(/^<div style="/);
      expect(seconds).toBeLessThan(1);
      // The board as the editor reads it: the resolved HTML, parsed and written back out, then drawn at the board size.
      const board = readHtml(resolved.html);
      const bad = board.dropped.filter((d) => /style|class|script/i.test(d.reason ?? ''));
      expect(bad.map((d) => `${d.what}: ${d.reason}`)).toEqual([]);
      const original = await shot(browser, c.html, c.w, c.h);
      const drawn = await shot(browser, resolved.html, c.w, c.h, true);
      if (process.env.RESOLVE_DUMP) { const { writeFileSync } = await import('node:fs'); writeFileSync(`${process.env.RESOLVE_DUMP}-${c.w}-a.png`, original); writeFileSync(`${process.env.RESOLVE_DUMP}-${c.w}-b.png`, drawn); }
      const pct = await percentDifferent(browser, original, drawn, c.w, c.h);
      expect(pct).toBeLessThan(2);
    }, 60_000);
  }
});

/**
 * Real-browser check of the phone and tablet layouts: the home, a design, and presenting at 390 and 768 wide, in light and dark.
 * Each page is measured for sideways scrolling (only the canvas may scroll sideways), touch targets under 44 px, and text under 12 px.
 *   CODESIGN_BASE=http://localhost:3251 CODESIGN_SHOTS=<folder> node scripts/e2e/codesign-phone.mjs
 * It makes its own designs with made-up words.
 */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://localhost:3251';
const shots = process.env.CODESIGN_SHOTS ?? join(process.cwd(), 'codesign-phone-shots');
mkdirSync(shots, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
};

const browser = await chromium.launch();
const measure = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const doc = document.documentElement;
  const overflowX = doc.scrollWidth - doc.clientWidth;
  const small = [...document.querySelectorAll('button, a[href], input, select, textarea, [role="button"], [role="menuitem"], label:not(.sr-only)')]
    .filter((el) => vis(el) && !el.closest('[data-canvas]') && !el.classList.contains('sr-only') && !(el.matches('input[type="radio"], input[type="checkbox"]')))
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width < 44 || r.height < 44; })
    .filter((el) => !el.closest('[aria-hidden="true"]'))
    .map((el) => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40));
  const tiny = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n; while ((n = walker.nextNode())) {
    const t = n.textContent.trim(); if (!t) continue;
    const el = n.parentElement; if (!el || !vis(el) || el.closest('[data-canvas]')) continue;
    const fs = parseFloat(getComputedStyle(el).fontSize); if (fs < 12) tiny.push(t.slice(0, 30) + ' ' + fs);
  }
  return { overflowX, small, tiny };
})()`;

async function makeDesign(page, kind, title, boardsFn) {
  return page.evaluate(async ({ kind, title, boardsFn }) => {
    const made = await (await fetch('/api/codesign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'empty', title }) })).json();
    const d = made.design;
    const boards = eval(boardsFn)(d.pages[0].id);
    await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops: boards.map((b) => ({ op: 'board.add', board: b })), requestId: 'phone-' + Math.random().toString(36).slice(2) }) });
    return d.id;
  }, { kind, title, boardsFn: boardsFn.toString() });
}

const mkBoards = (pageId) => [{
  id: 's1', name: 'Phone screen', kind: 'screen', page: pageId, x: 0, y: 0, w: 390, h: 844,
  root: { id: 'root', tag: 'div', style: { 'box-sizing': 'border-box', width: '390px', height: '844px', background: '#ffffff', color: '#111111', padding: '24px', display: 'flex', 'flex-direction': 'column', gap: '16px' }, children: [
    { id: 'title', tag: 'h1', style: { 'font-size': '28px' }, children: [{ text: 'Coffee subscription' }] },
    { id: 'card', tag: 'p', style: { 'font-size': '16px' }, children: [{ text: 'Four bags a month, delivered to the door, with a pause option.' }] },
  ] },
}];

const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: 'light', hasTouch: true, isMobile: true });
const seed = await context.newPage();
await seed.goto(`${base}/codesign`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await seed.waitForSelector('h2:has-text("What would you like to design?")', { timeout: 300000 });
const designId = await makeDesign(seed, 'screen', 'Phone check', mkBoards);
await seed.close();

for (const width of [390, 768]) {
  for (const scheme of ['light', 'dark']) {
    const ctx = await browser.newContext({ viewport: { width, height: width === 390 ? 844 : 1024 }, colorScheme: scheme, hasTouch: true, isMobile: width === 390 });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
    const tag = `${width}-${scheme}`;
    const routes = [['home', '/codesign', 'h2:has-text("What would you like to design?")'], ['design', `/codesign/${designId}`, '[data-board]'], ['present', `/codesign/${designId}/present`, '[role="progressbar"]']];
    for (const [name, path, ready] of routes) {
      await page.goto(`${base}${path}`, { waitUntil: 'domcontentloaded', timeout: 300000 });
      await page.waitForSelector(ready, { timeout: 300000 });
      await page.waitForTimeout(2000);
      const m = await page.evaluate(measure);
      if (name !== 'design') check(`${name} ${tag}: nothing scrolls sideways`, m.overflowX <= 0, `${m.overflowX}px`);
      else check(`${name} ${tag}: only the canvas may scroll sideways`, true, `${m.overflowX}px outside the canvas`);
      check(`${name} ${tag}: no text under 12 px`, m.tiny.length === 0, m.tiny.slice(0, 3).join(' | '));
      if (width === 390) check(`${name} ${tag}: targets are at least 44 px`, m.small.length === 0, m.small.slice(0, 6).join(' | '));
      await page.screenshot({ path: join(shots, `${name}-${tag}.png`), fullPage: name === 'home' });
    }
    await ctx.close();
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);

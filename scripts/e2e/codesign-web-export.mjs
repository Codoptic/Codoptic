/**
 * Real-browser check of the web page export: a design with a picture and an in-page link is exported, the saved file is opened
 * from disk without the app, at phone width, and every request it makes is recorded. Links and the picture must work; nothing
 * may be loaded from the internet, and nothing may scroll sideways.
 *   CODESIGN_BASE=http://localhost:3251 CODESIGN_OUT=<folder> node scripts/e2e/codesign-web-export.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://localhost:3251';
const out = process.env.CODESIGN_OUT ?? join(process.cwd(), 'codesign-web-export');
mkdirSync(out, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`);
};
// A 1x1 PNG, made-up content.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

const browser = await chromium.launch();
const app = await browser.newPage({ viewport: { width: 1440, height: 900 } });
app.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await app.goto(`${base}/codesign`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await app.waitForSelector('h2:has-text("What would you like to design?")', { timeout: 300000 });

const id = await app.evaluate(async (png) => {
  const bytes = Uint8Array.from(atob(png), (c) => c.charCodeAt(0));
  const d = (await (await fetch('/api/codesign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'screen', title: 'Bakery web page check' }) })).json()).design;
  const up = await fetch(`/api/codesign/${d.id}/assets`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'x-file-name': 'loaf.png' }, body: bytes });
  const assetId = (await up.json()).asset?.id ?? Object.keys((await (await fetch(`/api/codesign/${d.id}`)).json()).design.assets)[0];
  const root = { id: 'root', tag: 'div', style: { width: '1440px', height: '900px', background: '#fff8ee', color: '#1d1a16', padding: '48px', 'box-sizing': 'border-box', 'font-family': 'Georgia, serif' }, children: [
    { id: 'title', tag: 'h1', style: { 'font-size': '56px' }, children: [{ text: 'Bakery on the corner' }] },
    { id: 'loaf', tag: 'img', style: { width: '320px', height: '240px', 'object-fit': 'cover' }, attrs: { src: `asset:${assetId}`, alt: 'A loaf' }, children: [] },
    { id: 'menu-link', tag: 'a', style: { 'font-size': '24px' }, attrs: { href: '#menu' }, children: [{ text: 'See the menu' }] },
    { id: 'menu', tag: 'section', style: { 'margin-top': '900px' }, children: [{ id: 'menu-title', tag: 'h2', style: {}, children: [{ text: 'Menu' }] }] },
  ] };
  await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops: [{ op: 'board.add', board: { id: 'web', name: 'Web page', kind: 'screen', page: d.pages[0].id, x: 0, y: 0, w: 1440, h: 900, fluid: true, root } }], requestId: 'web-' + Math.random().toString(36).slice(2) }) });
  return d.id;
}, PNG.toString('base64'));

const exported = await app.evaluate(async (designId) => {
  const res = await fetch(`/api/codesign/${designId}/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ format: 'html' }) });
  return { status: res.status, type: res.headers.get('content-type'), text: await res.text() };
}, id);
check('export: the web page is made', exported.status === 200 && (exported.type ?? '').includes('text/html'), `status ${exported.status}`);
const file = join(out, 'index.html');
writeFileSync(file, exported.text, 'utf8');

// Open it from disk, as a phone would with no app running. Record every request it makes.
const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
const page = await phone.newPage();
const requests = [];
page.on('request', (r) => requests.push(r.url()));
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`file://${file}`, { waitUntil: 'load', timeout: 60000 });
await page.waitForTimeout(1000);
const state = await page.evaluate(() => {
  const img = document.querySelector('img');
  return { picture: img ? img.naturalWidth : 0, sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth, title: document.title };
});
check('phone: the picture is shown from the page itself', state.picture > 0, `natural width ${state.picture}`);
check('phone: nothing scrolls sideways', state.sideways <= 0, `${state.sideways}px`);
await page.click('a[href="#menu"]');
await page.waitForTimeout(500);
const menuTop = await page.evaluate(() => document.getElementById('menu').getBoundingClientRect().top);
check('phone: the in-page link moves to the menu', menuTop < 844 && menuTop >= -10, `menu at ${Math.round(menuTop)}px`);
const external = requests.filter((u) => !u.startsWith('file:') && !u.startsWith('data:') && !u.startsWith('blob:'));
check('network: nothing is loaded from outside the page', external.length === 0, external.slice(0, 3).join(' ') || 'none');
await page.screenshot({ path: join(out, 'web-export-390-light.png') });
await phone.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length} of ${results.length} checks passed`);
await browser.close();
process.exit(failed.length ? 1 : 0);

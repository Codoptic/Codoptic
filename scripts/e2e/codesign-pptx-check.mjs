/**
 * Makes a six-slide deck with a narrow word and one board of another size, exports it as PowerPoint through the export route,
 * and saves the file (a ZIP of one PowerPoint per size) for a check in LibreOffice.
 *   CODESIGN_BASE=http://localhost:3251 CODESIGN_OUT=<folder> node scripts/e2e/codesign-pptx-check.mjs
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const base = process.env.CODESIGN_BASE ?? 'http://localhost:3251';
const out = process.env.CODESIGN_OUT ?? join(process.cwd(), 'codesign-pptx-check');
mkdirSync(out, { recursive: true });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('pageerror', (e) => console.log('PAGEERROR', e.message));
await page.goto(`${base}/codesign`, { waitUntil: 'domcontentloaded', timeout: 300000 });
await page.waitForSelector('h2:has-text("What would you like to design?")', { timeout: 300000 });
const words = ['Settings', 'Pricing', 'Schedule', 'Account', 'Support', 'Reports'];
const result = await page.evaluate(async (words) => {
  const d = (await (await fetch('/api/codesign', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'empty', title: 'Deck check' }) })).json()).design;
  const pageId = d.pages[0].id;
  const slides = words.map((w, i) => ({ id: `s${i + 1}`, name: `Slide ${i + 1}`, kind: 'slide', page: pageId, x: i * 1400, y: 0, w: 1280, h: 720, root: { id: 'root', tag: 'div', style: { width: '1280px', height: '720px', background: '#ffffff', color: '#14161c', padding: '64px', 'box-sizing': 'border-box', 'font-family': 'Inter, sans-serif', display: 'flex', 'flex-direction': 'column', gap: '28px' }, children: [
    { id: `t${i}`, tag: 'h1', style: { 'font-size': '72px', margin: '0' }, children: [{ text: `${w} for the shop` }] },
    { id: `b${i}`, tag: 'p', style: { 'font-size': '28px', 'line-height': '40px', margin: '0', 'max-width': '900px' }, children: [{ text: 'A short paragraph that explains the slide in plain words, with two lines of body text.' }] },
    { id: `k${i}`, tag: 'div', style: { width: '260px', 'font-size': '36px', 'font-weight': '700', color: '#1f3fe0', border: '3px solid #1f3fe0', padding: '12px 16px', 'border-radius': '12px' }, children: [{ text: w }] },
  ] } }));
  const odd = { id: 's7', name: 'Odd size', kind: 'social', page: pageId, x: 0, y: 900, w: 800, h: 600, root: { id: 'root', tag: 'div', style: { width: '800px', height: '600px', background: '#eef2ff', color: '#14161c', padding: '48px', 'box-sizing': 'border-box' }, children: [{ id: 'odd-t', tag: 'h1', style: { 'font-size': '56px', margin: '0' }, children: [{ text: 'A different size' }] }] } };
  await fetch(`/api/codesign/${d.id}/change`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ base: d.revision, by: 'person', ops: [...slides, odd].map((b) => ({ op: 'board.add', board: b })), requestId: 'deck-' + Math.random().toString(36).slice(2) }) });
  const res = await fetch(`/api/codesign/${d.id}/export`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ format: 'pptx' }) });
  const buf = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get('content-type'), notes: res.headers.get('x-export-notes'), b64: btoa(String.fromCharCode(...buf)) };
}, words);
console.log('status', result.status, result.type, decodeURIComponent(result.notes ?? '').slice(0, 300));
writeFileSync(join(out, 'deck-check.zip'), Buffer.from(result.b64, 'base64'));
await browser.close();

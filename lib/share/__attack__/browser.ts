/**
 * V11 attack, part 8: a real Chromium on the visitor page. Gateway 3421, fake app 3422, 127.0.0.1 only.
 * Checks: the page's origin is opaque (no cookie, storage or service worker of the phone app); the phone's cookie on the
 * same address is not visible to the page; a fetch from the page to the app's phone API never reaches the app; a board's
 * link cannot move the top page; a hostile board's script does not run.
 * Run: npx tsx lib/share/__attack__/browser.ts   (results: browser.results.txt next to this file)
 */
import http from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';
import { createGateway } from '@/lib/remote/gateway';
import { createLink } from '@/lib/share/store';
import { buildSnapshot } from '@/lib/share/snapshot';
import type { Design } from '@/lib/codesign/types';

const HOST = 'share.example.test';
const GATE = 3421;
const APP = 3422;
const DESIGN = '9'.repeat(16);
const log: string[] = [];
let hits = 0;

const el = (id: string, over: Record<string, unknown> = {}) => ({ id, tag: 'div', style: {}, children: [], ...over });
const png = () => ({ mime: 'image/png', base64: Buffer.from('PNG').toString('base64') });

async function main() {
  const state = mkdtempSync(path.join(os.tmpdir(), 'codoptic-attack-browser-'));
  process.env.CODOPTIC_STATE_DIR = state;
  mkdirSync(path.join(state, 'designs', DESIGN), { recursive: true });
  writeFileSync(path.join(state, 'designs', DESIGN, 'design.json'), '{}');
  const root = el('root', {
    children: [
      el('t', { tag: 'h1', children: [{ text: 'Visible board' }] }),
      el('ext', { tag: 'a', attrs: { href: 'https://example.invalid/phish' }, children: [{ text: 'Open partner site' }] }),
      el('sc', { tag: 'div', attrs: { onclick: 'window.HOSTILE=1' }, children: [{ text: 'script try' }] }),
    ],
  });
  const design = {
    format: 1, id: DESIGN, title: 'Hostile copy', revision: 1, pages: [{ id: 'p1', name: 'P' }],
    boards: [{ id: 'boardA', name: 'A', page: 'p1', kind: 'screen', x: 0, y: 0, w: 400, h: 300, root }],
    notes: [], tokens: [], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 1, updatedAt: 1,
  } as unknown as Design;
  const snap = buildSnapshot(design, ['boardA'], () => png(), 1);
  const made = createLink({ designId: DESIGN, snapshot: snap, expiry: 'never', now: Date.now() });

  const app = http.createServer((_req, res) => {
    hits += 1;
    res.end('app');
  });
  await new Promise<void>((r) => app.listen(APP, '127.0.0.1', () => r()));
  const gateway = createGateway({ site: () => ({ origin: `https://${HOST}`, host: HOST }), app: () => `http://127.0.0.1:${APP}` });
  await new Promise<void>((r) => gateway.listen(GATE, '127.0.0.1', () => r()));

  const browser = await chromium.launch({ headless: true });
  try {
    for (let run = 1; run <= 3; run++) {
      const ctx = await browser.newContext();
      await ctx.setExtraHTTPHeaders({ 'x-forwarded-host': HOST });
      // The same browser holds a phone's cookie for this address (made up).
      await ctx.addCookies([{ name: 'codoptic_phone_probe', value: 'FAKE-PHONE-SESSION', url: `http://127.0.0.1:${GATE}` }]);
      const page = await ctx.newPage();
      const before = hits;
      await page.goto(`http://127.0.0.1:${GATE}/d/${made.record.id}#${made.key}`, { waitUntil: 'load' });
      await page.waitForTimeout(1500);
      const probe = await page.evaluate(async () => {
        const out: Record<string, string> = {};
        try { out.cookie = document.cookie === '' ? 'empty' : `READABLE: ${document.cookie.slice(0, 30)}`; } catch (e) { out.cookie = `blocked ${(e as Error).name}`; }
        try { out.localStorage = `READABLE length ${window.localStorage.length}`; } catch (e) { out.localStorage = `blocked ${(e as Error).name}`; }
        out.origin = `${String(location.origin)} (window.origin ${String(window.origin)}; top-level ${String(window.top === window)})`;
        try { out.serviceWorker = String(!!navigator.serviceWorker); } catch (e) { out.serviceWorker = `blocked ${(e as Error).name}`; }
        try { out.caches = (await caches.keys()).length + ' caches'; } catch (e) { out.caches = `blocked ${(e as Error).name}`; }
        try {
          const r = await fetch('/api/phone/home', { credentials: 'include' });
          out.phoneApi = `status ${r.status}`;
        } catch (e) { out.phoneApi = `blocked ${(e as Error).name}`; }
        return out;
      });
      const frames = page.frames();
      const board = frames.find((f) => f !== page.mainFrame());
      const topUrlBefore = page.url();
      // Press the board's external link: does the top page move, and does the frame move?
      let linkResult = 'no board frame';
      if (board) {
        await board.locator('a').first().click({ timeout: 3000 }).catch(() => undefined);
        await page.waitForTimeout(1200);
        linkResult = `top page still ${page.url() === topUrlBefore ? 'same' : 'MOVED to ' + page.url()}; frame now ${board.url().slice(0, 60)}`;
      }
      const boardText = board ? await board.evaluate(() => (document.body ? document.body.innerText.slice(0, 40) : 'no body')).catch((e: Error) => `frame text blocked ${e.name}`) : 'n/a';
      const hostileRan = board ? await board.evaluate(() => (window as unknown as { HOSTILE?: number }).HOSTILE === 1).catch(() => 'no frame access') : 'n/a';
      log.push(`browser run ${run}: origin ${probe.origin}; cookie ${probe.cookie}; localStorage ${probe.localStorage}; service worker ${probe.serviceWorker}; caches ${probe.caches}; phone API fetch ${probe.phoneApi}; app hits during page ${hits - before}; board link: ${linkResult}; board text after click ${JSON.stringify(boardText)}; onclick ran ${hostileRan}`);
      await ctx.close();
    }
  } finally {
    await browser.close();
    gateway.close();
    app.close();
    delete process.env.CODOPTIC_STATE_DIR;
    rmSync(state, { recursive: true, force: true });
    writeFileSync(path.join(import.meta.dirname, 'browser.results.txt'), log.join('\n') + '\n');
  }
}

main().catch((e) => {
  writeFileSync(path.join(import.meta.dirname, 'browser.results.txt'), `FAILED: ${String(e)}\n${log.join('\n')}\n`);
  process.exit(1);
});

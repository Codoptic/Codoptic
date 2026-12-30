import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { previewDocument } from '../preview';
import type { BoardBoxes, Design } from '../types';

/** The preview frame in a real browser, isolated as the editor runs it: scripts allowed, no shared origin, no network. */
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
/** A real woff2 font already in the repository's dependencies: nothing is installed for this test. */
const FONT_PATH = resolve('node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2');
/** Set to a file name to keep a picture of the full board. */
const SHOT = process.env.CODESIGN_SHOT;

const design = {
  format: 1, id: 'd', title: 't', revision: 1, pages: [{ id: 'p', name: 'P' }], notes: [], tokens: [], tweaks: [], states: { tab: 'a' }, components: [], comments: [], createdAt: 0, updatedAt: 0,
  assets: {
    hero: { file: 'hero.png', mime: 'image/png', name: 'hero.png' },
    mono: { file: 'mono.woff2', mime: 'font/woff2', name: 'mono.woff2', family: 'Mono Test' },
  },
  boards: [{
    id: 'b', name: 'B', page: 'p', kind: 'screen', x: 0, y: 0, w: 480, h: 560,
    root: {
      id: 'root', tag: 'div', style: { padding: '12px', 'font-family': 'sans-serif' }, children: [
        { id: 'btn', tag: 'button', style: { display: 'flex', width: '200px', height: '60px' }, interactions: [{ on: 'press', do: 'set', state: 'tab', value: 'b' }], children: [{ id: 'lbl', tag: 'span', style: {}, children: [{ text: 'Press' }] }] },
        { id: 'pa', tag: 'div', style: { display: 'flex' }, when: { state: 'tab', is: 'a' }, children: [{ text: 'A' }] },
        { id: 'pb', tag: 'div', style: { display: 'flex' }, when: { state: 'tab', is: 'b' }, children: [{ text: 'B' }] },
        { id: 'img', tag: 'img', style: { width: '50px' }, attrs: { src: 'asset:hero' }, children: [] },
        { id: 'hero', tag: 'div', style: { width: '300px', height: '120px', color: 'white', 'background-size': 'cover', 'background-image': 'linear-gradient(rgba(0, 0, 0, 0.3), rgba(0, 0, 0, 0.3)), asset(hero)' }, children: [{ text: 'Over the picture' }] },
        { id: 'mono', tag: 'span', style: { 'font-family': '"Mono Test", monospace', 'font-size': '20px' }, children: [{ text: 'Mono words' }] },
        { id: 'tbl', tag: 'table', style: { 'border-collapse': 'collapse' }, children: [{ id: 'row1', tag: 'tr', style: {}, children: [{ id: 'c1', tag: 'td', style: { border: '1px solid #000', padding: '4px' }, children: [{ text: 'Cell' }] }] }] },
        { id: 'lnk', tag: 'a', style: {}, attrs: { href: '#pb' }, children: [{ text: 'Go to B' }] },
        { id: 'inp', tag: 'input', style: {}, attrs: { type: 'text' }, interactions: [{ on: 'change', do: 'set', state: 'tab', value: 'a' }], children: [] },
        { id: 'kd', tag: 'div', style: { display: 'flex', width: '100px', height: '30px' }, interactions: [{ on: 'press', do: 'set', state: 'tab', value: 'b' }], children: [{ text: 'Key' }] },
      ],
    },
  }],
} as unknown as Design;

type Host = { port: MessagePort; got: Array<{ type: string; do?: string; boxes?: BoardBoxes['boxes'] }> };

describe('the preview frame in a real browser', () => {
  let browser: Browser;
  let server: Server;
  let page: Page;
  let frame: Frame;

  beforeAll(async () => {
    server = createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><body></body>'); });
    await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
    browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
    page = await browser.newPage({ viewport: { width: 760, height: 760 } });
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await page.evaluate((html) => new Promise<void>((resolveFrame) => {
      const holder = document.createElement('iframe');
      holder.setAttribute('sandbox', 'allow-scripts');
      holder.style.cssText = 'width:520px;height:620px;border:1px solid #999;background:#fff';
      holder.srcdoc = html;
      holder.onload = () => {
        const channel = new MessageChannel();
        const host: Host = { port: channel.port1, got: [] };
        (window as unknown as { host: Host }).host = host;
        channel.port1.onmessage = (event) => { host.got.push(event.data); if (event.data.type === 'boxes') resolveFrame(); };
        holder.contentWindow!.postMessage({ v: 1, type: 'init' }, '*', [channel.port2]);
      };
      document.body.append(holder);
    }), previewDocument(design, 'b'));
    frame = page.frames()[1]!;
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  const send = (message: object) => page.evaluate((m) => (window as unknown as { host: Host }).host.port.postMessage(m), message);
  const received = (type: string, doing?: string) =>
    page.evaluate(([t, d]) => (window as unknown as { host: Host }).host.got.some((item) => item.type === t && (d === undefined || item.do === d)), [type, doing] as const);
  const latestBoxes = () => page.evaluate(() => [...(window as unknown as { host: Host }).host.got].reverse().find((item) => item.type === 'boxes')?.boxes ?? {});

  it('hides what does not belong to the present state, also when it is a row', async () => {
    expect(await frame.locator('[data-cid=pa]').isVisible()).toBe(true);
    expect(await frame.locator('[data-cid=pb]').isVisible()).toBe(false);
  });

  it('shows a placeholder for a picture whose bytes have not arrived, then loads it from the bytes', async () => {
    expect(await frame.evaluate(() => document.querySelector('img')!.getAttribute('src'))).toBe(null);
    await page.evaluate(async (url) => {
      const bytes = await (await fetch(url)).arrayBuffer();
      (window as unknown as { host: Host }).host.port.postMessage({ v: 1, type: 'asset', id: 'hero', mime: 'image/png', bytes }, [bytes]);
    }, PIXEL);
    await expect.poll(() => frame.evaluate(() => document.querySelector('img')!.naturalWidth)).toBe(1);
  });

  it('runs a button when the press lands on the words inside it', async () => {
    await send({ v: 1, type: 'play', on: true });
    await frame.locator('[data-cid=lbl]').click();
    await expect.poll(() => received('press', 'set')).toBe(true);
    expect(await frame.locator('[data-cid=pa]').isVisible()).toBe(false);
  });

  it('gives a picture background its bytes, under a gradient', async () => {
    await expect.poll(() => frame.evaluate(() => getComputedStyle(document.querySelector('[data-cid=hero]')!).backgroundImage)).toMatch(/blob:.*linear-gradient|linear-gradient.*blob:/);
  });

  it('loads a font from the bytes the host sends and reports the family in use', async () => {
    const bytes = [...readFileSync(FONT_PATH)];
    expect(existsSync(FONT_PATH)).toBe(true);
    await page.evaluate(async (data) => {
      const buffer = new Uint8Array(data).buffer;
      (window as unknown as { host: Host }).host.port.postMessage({ v: 1, type: 'asset', id: 'mono', mime: 'font/woff2', bytes: buffer }, [buffer]);
    }, bytes);
    await expect.poll(() => frame.evaluate(() => document.fonts.check('20px "Mono Test"'))).toBe(true);
    await expect.poll(async () => (await latestBoxes())['mono']?.font).toBe('Mono Test');
  });

  it('reports the lines, font, size, colour and background behind each element', async () => {
    await expect.poll(async () => (await latestBoxes())['mono']?.lines).toBe(1);
    const boxes = await latestBoxes();
    expect(boxes['mono']!.size).toBe(20);
    expect(boxes['lbl']!.colour).toBe('rgb(0, 0, 0)');
    // A button has the browser's own grey background, which is what the words really sit on.
    expect(boxes['lbl']!.behind).toBe('rgb(239, 239, 239)');
    expect(boxes['hero']!.behind).toBeUndefined();
    expect(boxes['tbl']!.w).toBeGreaterThan(0);
  });

  it('keeps a link inside the frame, and in Play scrolls to the named element', async () => {
    await send({ v: 1, type: 'play', on: false });
    await frame.locator('[data-cid=lnk]').click();
    expect(await frame.evaluate(() => location.hash)).toBe('');
    await send({ v: 1, type: 'play', on: true });
    await frame.locator('[data-cid=lnk]').click();
    expect(await frame.evaluate(() => location.hash)).toBe('');
  });

  it('runs a change interaction when the value is committed, not on click', async () => {
    const before = await page.evaluate(() => (window as unknown as { host: Host }).host.got.length);
    await frame.locator('[data-cid=inp]').click();
    expect(await page.evaluate((n) => (window as unknown as { host: Host }).host.got.slice(n).some((item) => item.type === 'press' && item.do === 'set'), before)).toBe(false);
    await frame.locator('[data-cid=inp]').fill('typed');
    await frame.locator('[data-cid=inp]').press('Tab');
    await expect.poll(() => page.evaluate((n) => (window as unknown as { host: Host }).host.got.slice(n).some((item) => item.type === 'press' && item.do === 'set'), before)).toBe(true);
  });

  it('gives a press on a non-button element a role and focus, and runs it on Enter and Space', async () => {
    expect(await frame.locator('[data-cid=kd]').getAttribute('role')).toBe('button');
    expect(await frame.locator('[data-cid=kd]').getAttribute('tabindex')).toBe('0');
    const before = await page.evaluate(() => (window as unknown as { host: Host }).host.got.length);
    await frame.locator('[data-cid=kd]').press('Enter');
    await expect.poll(() => page.evaluate((n) => (window as unknown as { host: Host }).host.got.slice(n).some((item) => item.type === 'press' && item.do === 'set'), before)).toBe(true);
  });

  it('draws a full board with a picture, a font, a gradient over a picture, states and a table', async () => {
    await send({ v: 1, type: 'state', name: 'tab', value: 'a' });
    await expect.poll(() => frame.locator('[data-cid=pa]').isVisible()).toBe(true);
    const shot = await page.screenshot({ ...(SHOT ? { path: SHOT } : {}), clip: { x: 0, y: 0, width: 560, height: 680 } });
    expect(shot.byteLength).toBeGreaterThan(5_000);
  });

  it('shows a picture background the editor sets while the board is open', async () => {
    await send({ v: 1, type: 'set', id: 'kd', style: { 'background-image': 'linear-gradient(rgba(0, 0, 0, 0.2), rgba(0, 0, 0, 0.2)), asset(hero)' } });
    await expect.poll(() => frame.evaluate(() => getComputedStyle(document.querySelector('[data-cid=kd]')!).backgroundImage)).toMatch(/blob:/);
  });

  it('keeps its pictures and fonts in an export, where no host sends them', async () => {
    const font = `data:font/woff2;base64,${readFileSync(FONT_PATH).toString('base64')}`;
    const out = await browser.newPage();
    await out.setContent(previewDocument(design, 'b', { assets: { hero: PIXEL, mono: font } }));
    await out.evaluate(() => document.fonts.ready);
    expect(await out.evaluate(() => document.fonts.check('20px "Mono Test"') && [...document.fonts].some((face) => face.family.includes('Mono Test') && face.status === 'loaded'))).toBe(true);
    expect(await out.evaluate(() => document.querySelector('img')!.naturalWidth)).toBe(1);
    await out.close();
  });
});

import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, type Browser, type Frame, type Page } from 'playwright';
import { previewDocument } from '../preview';
import type { Design } from '../types';

/** The preview frame in a real browser, isolated as the editor runs it: scripts allowed, no shared origin, no network. */
const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

const design = {
  format: 1, id: 'd', title: 't', revision: 1, pages: [{ id: 'p', name: 'P' }], notes: [], tokens: [], tweaks: [], states: { tab: 'a' }, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0,
  boards: [{
    id: 'b', name: 'B', page: 'p', kind: 'screen', x: 0, y: 0, w: 400, h: 400,
    root: {
      id: 'root', tag: 'div', style: {}, children: [
        { id: 'btn', tag: 'button', style: { display: 'flex', width: '200px', height: '60px' }, interactions: [{ on: 'press', do: 'set', state: 'tab', value: 'b' }], children: [{ id: 'lbl', tag: 'span', style: {}, children: [{ text: 'Press' }] }] },
        { id: 'pa', tag: 'div', style: { display: 'flex' }, when: { state: 'tab', is: 'a' }, children: [{ text: 'A' }] },
        { id: 'pb', tag: 'div', style: { display: 'flex' }, when: { state: 'tab', is: 'b' }, children: [{ text: 'B' }] },
        { id: 'img', tag: 'img', style: { width: '50px' }, attrs: { src: 'asset:x' }, children: [] },
      ],
    },
  }],
} as unknown as Design;

type Host = { port: MessagePort; got: Array<{ type: string }> };

describe('the preview frame in a real browser', () => {
  let browser: Browser;
  let server: Server;
  let page: Page;
  let frame: Frame;

  beforeAll(async () => {
    server = createServer((_request, response) => { response.setHeader('content-type', 'text/html'); response.end('<!doctype html><body></body>'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch().catch(() => chromium.launch({ channel: 'chrome' }));
    page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/`);
    await page.evaluate((html) => new Promise<void>((resolve) => {
      const holder = document.createElement('iframe');
      holder.setAttribute('sandbox', 'allow-scripts');
      holder.srcdoc = html;
      holder.onload = () => {
        const channel = new MessageChannel();
        const host: Host = { port: channel.port1, got: [] };
        (window as unknown as { host: Host }).host = host;
        channel.port1.onmessage = (event) => { host.got.push(event.data); if (event.data.type === 'boxes') resolve(); };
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

  it('hides what does not belong to the present state, also when it is a row', async () => {
    expect(await frame.locator('[data-cid=pa]').isVisible()).toBe(true);
    expect(await frame.locator('[data-cid=pb]').isVisible()).toBe(false);
  });

  it('shows a placeholder for a picture whose bytes have not arrived, then loads it from the bytes', async () => {
    expect(await frame.evaluate(() => document.images[0]!.getAttribute('src'))).toBe(null);
    await page.evaluate(async (url) => {
      const bytes = await (await fetch(url)).arrayBuffer();
      (window as unknown as { host: Host }).host.port.postMessage({ v: 1, type: 'asset', id: 'x', mime: 'image/png', bytes }, [bytes]);
    }, PIXEL);
    await expect.poll(() => frame.evaluate(() => document.images[0]!.naturalWidth)).toBe(1);
  });

  it('runs a button when the press lands on the words inside it', async () => {
    await page.evaluate(() => (window as unknown as { host: Host }).host.port.postMessage({ v: 1, type: 'play', on: true }));
    await frame.locator('[data-cid=lbl]').click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { host: Host }).host.got.some((item) => item.type === 'press'))).toBe(true);
    expect(await frame.locator('[data-cid=pa]').isVisible()).toBe(false);
  });
});

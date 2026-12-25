// Takes the first two pictures in Settings, Browsers from a real Chrome with a throwaway profile. Usage: node scripts/live/browser-guide-shots.mjs
// The third comes from: tsx scripts/live/browser-probe.ts chrome --guide
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = mkdtempSync(path.join(os.tmpdir(), 'cbg-'));
const child = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [`--user-data-dir=${dir}`, '--headless=new', '--no-first-run', '--use-mock-keychain', '--remote-debugging-pipe', '--enable-unsafe-extension-debugging', 'about:blank'], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
let id = 0;
let text = '';
const waiting = new Map();
child.stdio[4].on('data', (chunk) => {
  text += chunk;
  for (let end = text.indexOf('\0'); end >= 0; end = text.indexOf('\0')) {
    const message = JSON.parse(text.slice(0, end));
    text = text.slice(end + 1);
    waiting.get(message.id)?.(message);
  }
});
const send = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
  id += 1;
  waiting.set(id, (message) => (message.error ? reject(new Error(`${method}: ${message.error.message}`)) : resolve(message.result)));
  child.stdio[3].write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await send('Extensions.loadUnpacked', { path: path.resolve('extensions/browser') });
  const { targetId } = await send('Target.createTarget', { url: 'chrome://extensions' });
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const run = (expression) => send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
  const shot = async (name, width, height, clip) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false }, sessionId);
    await wait(700);
    const { data } = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) }, sessionId);
    writeFileSync(`public/guides/browsers/${name}.png`, Buffer.from(data, 'base64'));
  };
  await wait(1_000);
  await run(`document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode').getAttribute('aria-pressed')==='true'||document.querySelector('extensions-manager').shadowRoot.querySelector('extensions-toolbar').shadowRoot.querySelector('#devMode').click()`);
  await shot('developer-mode', 900, 300, { x: 588, y: 0, width: 312, height: 180 });
  await shot('load-unpacked', 900, 300, { x: 0, y: 0, width: 312, height: 180 });
} finally {
  child.kill();
  await wait(500);
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { extensionDriver, linkStatus, startBridge, stopBridge } from '../bridge';
import { browsersView, connectBrowser, disconnectBrowser, extensionZip } from '../install';
import { EXTENSION_ID, hostManifestPath, socketPath } from '../paths';
import { assertAllowed, changes, pickDriver } from '../session';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'cb-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  vi.stubEnv('CODOPTIC_BROWSER_SUPPORT_DIR', path.join(dir, 'support'));
});
afterEach(async () => {
  await stopBridge();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for the helper the browser starts. */
async function browser(answer: (message: { id: number; method: string; params: unknown }) => unknown, hello: Record<string, unknown> = {}) {
  const socket = net.connect(socketPath());
  socket.setEncoding('utf8');
  // A test may end while this one is still connecting.
  socket.on('error', () => undefined);
  let text = '';
  socket.on('data', (chunk) => {
    text += chunk;
    for (let end = text.indexOf('\n'); end >= 0; end = text.indexOf('\n')) {
      const message = JSON.parse(text.slice(0, end)) as { id: number; method: string; params: unknown };
      text = text.slice(end + 1);
      const body = answer(message);
      if (body !== undefined) socket.write(`${JSON.stringify({ id: message.id, ...(body as object) })}\n`);
    }
  });
  socket.write(`${JSON.stringify({ event: 'hello', browser: 'chrome', version: '151', profile: 'p1', extension: '1.0.0', ...hello })}\n`);
  await vi.waitFor(() => expect(linkStatus((hello.browser as 'chrome') ?? 'chrome').connected).toBe(true));
  return socket;
}

describe('the link to a browser', () => {
  it('is a file only this user can open, and carries calls and errors', async () => {
    await startBridge();
    expect(statSync(socketPath()).mode & 0o777).toBe(0o600);
    expect(statSync(path.dirname(socketPath())).mode & 0o777).toBe(0o700);
    await browser((message) => (message.method === 'tabs' ? { result: [{ tabId: 7, url: 'https://a.example/', title: 'A' }] } : { error: { code: 'paused', message: 'Paused.' } }));
    const driver = extensionDriver('chrome')!;
    await expect(driver.call('tabs')).resolves.toEqual([{ tabId: 7, url: 'https://a.example/', title: 'A' }]);
    await expect(driver.call('open', { url: 'https://a.example' })).rejects.toMatchObject({ code: 'paused', message: 'Paused.' });
  });

  it('ends waiting calls when the browser goes, and when the run is stopped', async () => {
    await startBridge();
    const socket = await browser(() => undefined);
    const stop = new AbortController();
    const stopped = extensionDriver('chrome')!.call('tabs', {}, stop.signal);
    stop.abort();
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' });
    const waiting = extensionDriver('chrome')!.call('tabs');
    socket.destroy();
    await expect(waiting).rejects.toMatchObject({ code: 'gone' });
    expect(linkStatus('chrome').connected).toBe(false);
  });

  it('starts once the server before it has let go of the file', async () => {
    mkdirSync(path.dirname(socketPath()), { recursive: true });
    const before = net.createServer((socket) => socket.end());
    await new Promise<void>((resolve) => before.listen(socketPath(), resolve));
    expect(await startBridge()).toBe(false);
    await new Promise<void>((resolve) => before.close(() => resolve()));
    await vi.waitFor(() => expect(existsSync(socketPath())).toBe(true), { timeout: 6_000 });
    await browser(() => ({ result: [] }));
    await expect(extensionDriver('chrome')!.call('tabs')).resolves.toEqual([]);
  }, 10_000);

  it('asks an older extension to load the new files, once', async () => {
    await startBridge('2.0.0');
    const asked: string[] = [];
    await browser((message) => { asked.push(message.method); return { result: {} }; });
    await browser((message) => { asked.push(message.method); return { result: {} }; });
    await vi.waitFor(() => expect(asked).toEqual(['reload']));
  });

  it('falls back to a connected browser, but never past one that was named', async () => {
    await startBridge();
    await browser(() => ({ result: {} }), { browser: 'brave' });
    expect(pickDriver().browser).toBe('brave');
    expect(() => pickDriver('edge')).toThrow('Microsoft Edge is not connected');
    expect(() => pickDriver('safari')).toThrow('Safari is not connected');
  });
});

describe('setting a browser up', () => {
  it('lets only our extension start the helper, and removes only its own file', () => {
    connectBrowser('chrome');
    const file = hostManifestPath('chrome');
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as { allowed_origins: string[]; path: string };
    expect(manifest.allowed_origins).toEqual([`chrome-extension://${EXTENSION_ID}/`]);
    expect(statSync(manifest.path).mode & 0o777).toBe(0o700);
    expect(browsersView().browsers.find((item) => item.id === 'chrome')).toMatchObject({ setUp: true, connected: false });
    // Another copy of Codoptic took it over: this one leaves it alone.
    writeFileSync(file, JSON.stringify({ ...manifest, path: '/elsewhere/start-helper' }));
    disconnectBrowser('chrome');
    expect(readFileSync(file, 'utf8')).toContain('/elsewhere');
  });

  it('keeps Chrome working when Brave, which reads the same file, is disconnected', async () => {
    connectBrowser('chrome');
    connectBrowser('brave');
    await startBridge(undefined, (id) => id === 'chrome');
    await browser(() => ({ result: {} }));
    disconnectBrowser('brave');
    expect(browsersView().browsers.filter((item) => item.setUp).map((item) => item.id)).toEqual(['chrome']);
    expect(linkStatus('chrome').connected).toBe(true);
    // Brave can still start the helper, but is turned away.
    const socket = net.connect(socketPath());
    const closed = new Promise((resolve) => socket.on('close', resolve));
    socket.write(`${JSON.stringify({ event: 'hello', browser: 'brave' })}\n`);
    await closed;
    disconnectBrowser('chrome');
    expect(existsSync(hostManifestPath('chrome'))).toBe(false);
  });

  it('gives a zip that unpacks to the extension, whose key makes the id the helper trusts', () => {
    const zip = path.join(dir, 'x.zip');
    writeFileSync(zip, extensionZip());
    execFileSync('unzip', ['-q', zip, '-d', dir]);
    const manifest = JSON.parse(readFileSync(path.join(dir, 'Codoptic extension', 'manifest.json'), 'utf8')) as { key: string; externally_connectable?: unknown; web_accessible_resources?: unknown };
    const hash = execFileSync('shasum', ['-a', '256'], { input: Buffer.from(manifest.key, 'base64'), encoding: 'utf8' });
    expect([...hash.slice(0, 32)].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('')).toBe(EXTENSION_ID);
    // No page can message the extension or load its files.
    expect(manifest.externally_connectable).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
  });
});

describe('what may be opened, and what changed', () => {
  it('refuses Codoptic itself, local files and metadata addresses', () => {
    vi.stubEnv('PORT', '3000');
    for (const url of ['http://localhost:3000/', 'http://127.0.0.1:3000/x', 'file:///etc/hosts', 'javascript:alert(1)', 'http://169.254.169.254/']) expect(() => assertAllowed(url), url).toThrow();
    expect(() => assertAllowed('http://localhost:5173/')).not.toThrow();
  });
  it('says when a list is only in another order', () => {
    expect(changes(['Price', 'A', 'B', 'C'], ['Price', 'C', 'B', 'A'])).toBe('The order changed. From there it now reads:\nC\nB\nA');
    expect(changes(['A', 'B'], ['A', 'B'])).toBe('');
  });

  it('lists only the lines that differ, counting repeats', () => {
    expect(changes(['a', 'b', 'b'], ['a', 'b', 'c'])).toBe('+ c\n- b');
    expect(changes(['a'], ['a'])).toBe('');
  });
});

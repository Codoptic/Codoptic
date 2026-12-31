/**
 * The pictures of the home page examples. Each is drawn once per version of its design, then kept on disk in the state folder's
 * cache. One headless browser serves them all, and they are drawn one after another: a request for a picture that is being
 * drawn waits for that one, rather than starting another. The browser closes after a minute with nothing to draw.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Browser } from 'playwright';
import { stateDir } from '@/lib/speech/paths';
import { closeBrowser, openBrowser } from './look/draw';
import { buildHomeExample, homeExample } from './homeExamples';
import type { Design } from './types';

/** How long the shared browser stays open with nothing to draw. */
const IDLE_MS = 60_000;

export type DrawBoard = (design: Design, boardId: string, browser: Browser) => Promise<Buffer>;

/** Picture requests being drawn now, by kind: a second request for the same picture joins the first. */
const inflight = new Map<string, Promise<Buffer>>();
/** The drawing queue: each picture starts when the one before it has finished. */
let queue: Promise<unknown> = Promise.resolve();
let browser: Promise<Browser> | null = null;
/** Opens the browser. Replaced in tests, so they draw nothing. */
let opener: () => Promise<Browser> = openBrowser;

/** For tests only: the function that opens the browser. */
export function setBrowserOpenerForTests(open: (() => Promise<Browser>) | null): void {
  opener = open ?? openBrowser;
  browser = null;
}
let idle: ReturnType<typeof setTimeout> | null = null;

/** Where the drawn pictures are kept: the cache folder of the state folder. */
export function examplesCacheDir(): string {
  return path.join(stateDir(), 'cache', 'codesign-examples');
}

function sharedBrowser(): Promise<Browser> {
  if (idle) clearTimeout(idle);
  idle = null;
  if (!browser) {
    browser = opener();
    // A browser that will not open is forgotten, so the next request tries again.
    browser.catch(() => {
      browser = null;
    });
  }
  return browser;
}

function closeWhenIdle(): void {
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => {
    const current = browser;
    browser = null;
    idle = null;
    void current?.then(closeBrowser, () => undefined);
  }, IDLE_MS);
  idle.unref?.();
}

function inQueue<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task);
  queue = run.catch(() => undefined);
  return run;
}

/**
 * The PNG of a home page example. `draw` makes the picture of its board with the browser it is given (the export's own guarded
 * drawing). Null for a kind that has no example.
 */
export async function examplePicture(kind: string, draw: DrawBoard): Promise<Buffer | null> {
  if (!homeExample(kind)) return null;
  const joined = inflight.get(kind);
  if (joined) return joined;
  const job = (async () => {
    const design = buildHomeExample(homeExample(kind)!);
    const version = createHash('sha256').update(JSON.stringify(design)).digest('hex').slice(0, 16);
    const folder = examplesCacheDir();
    const file = path.join(folder, `${kind}-${version}.png`);
    const kept = await fs.readFile(file).catch(() => null);
    if (kept) return kept;
    const png = await inQueue(async () => {
      try {
        return await draw(design, design.boards[0]!.id, await sharedBrowser());
      } finally {
        closeWhenIdle();
      }
    });
    await fs.mkdir(folder, { recursive: true });
    const partial = `${file}.${process.pid}.tmp`;
    await fs.writeFile(partial, png);
    await fs.rename(partial, file);
    return png;
  })().finally(() => {
    inflight.delete(kind);
  });
  inflight.set(kind, job);
  return job;
}

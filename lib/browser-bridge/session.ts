import { isOwnServerUrl } from '@/lib/security/ownServer';
import { checkOutboundModelUrl } from '@/lib/security/outboundUrl';
import { extensionDriver, linkStatus, notConnected, restBrowsers } from './bridge';
import { readBrowserSettings } from './install';
import { nameOf } from './paths';
import { safariDriver } from './safari';
import { BROWSER_IDS, BrowserError, type BrowserDriver, type BrowserId, type FrameRead, type Located, type TabBrief } from './types';
import { processShared } from '@/lib/processShared';
import { screenEnded } from '@/lib/live-view/hub';

/** Runs that have used a browser and are still going. The last one to end takes the browser's "being controlled" bar away. */
const users = processShared('browserBridge.users', () => new Set<string>());
export const usesBrowser = (runId: string) => void users.add(runId);
/** Sites the person let a run click and type on without asking each time, each in one browser. Gone when the run ends. */
const allowedSites = processShared('browserBridge.allowedSites', () => new Map<string, Set<string>>());
export const allowSite = (runId: string, site: string) => void allowedSites.set(runId, (allowedSites.get(runId) ?? new Set()).add(site));
export const siteAllowed = (runId: string, site: string): boolean => allowedSites.get(runId)?.has(site) ?? false;

export function browserRunEnded(runId: string): void {
  screenEnded(runId);
  allowedSites.delete(runId);
  if (users.delete(runId) && users.size === 0) void restBrowsers();
}

/** The browser asked for, else the default, else any that is connected. */
export function pickDriver(wanted?: string): BrowserDriver {
  const saved = readBrowserSettings();
  const driverOf = (id: BrowserId) => (id === 'safari' ? (saved.safari ? safariDriver : null) : extensionDriver(id));
  if (wanted) {
    const id = BROWSER_IDS.find((item) => item === wanted.toLowerCase() || nameOf(item).toLowerCase() === wanted.toLowerCase());
    if (!id) throw new BrowserError('unknownBrowser', `Codoptic works with ${BROWSER_IDS.join(', ')}.`);
    const driver = driverOf(id);
    if (!driver) throw notConnected(id);
    return driver;
  }
  for (const id of [saved.defaultBrowser, ...BROWSER_IDS]) {
    const driver = driverOf(id);
    if (driver && !(id !== 'safari' && linkStatus(id).paused && id !== saved.defaultBrowser)) return driver;
  }
  throw notConnected(saved.defaultBrowser);
}

/** Refuses what no agent may open in the person's browser: Codoptic's own page, which approves the agent, and cloud metadata. */
export function assertAllowed(url: string): void {
  const checked = checkOutboundModelUrl(url);
  if (!checked.ok) throw new BrowserError('refused', checked.error);
  if (isOwnServerUrl(url)) throw new BrowserError('refused', 'That is Codoptic itself, which the agent may not open or use.');
}

export const siteOf = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

/** What "allow this site" covers: this address, http or https, in this browser. */
export const grantOf = (browser: string, url: string) => {
  try {
    return `${browser} ${new URL(url).origin}`;
  } catch {
    return `${browser} ${url}`;
  }
};

/** The person's browser, for testing pages of the project. Safari cannot be driven that way. */
export function pageTestDriver(): BrowserDriver | null {
  const saved = readBrowserSettings();
  for (const id of [saved.defaultBrowser, ...BROWSER_IDS]) {
    const driver = id === 'safari' || linkStatus(id).paused ? null : extensionDriver(id);
    if (driver) return driver;
  }
  return null;
}

export interface PageView {
  tab: TabBrief;
  lines: string[];
  /** The page says it is still loading something. */
  busy: boolean;
}

/** The page as lines. A control in a frame gets the frame's number in front of its reference. */
export async function readPage(driver: BrowserDriver, tabId: number, signal?: AbortSignal): Promise<PageView> {
  const frames = await driver.call<FrameRead[]>('page', { tabId, name: 'read' }, signal);
  const top = frames.find((frame) => frame.frameId === 0) ?? frames[0];
  if (!top) throw new BrowserError('failed', 'The page could not be read. It may still be loading.');
  if (frames.some((frame) => frame.error === 'codoptic')) throw new BrowserError('refused', 'That page is Codoptic itself, which the agent may not read or use.');
  assertAllowed(top.url);
  const lines: string[] = [];
  for (const frame of frames) {
    // Adverts and trackers sit in frames of other sites, mostly with nothing to use, so those get little room.
    const other = siteOf(frame.url) !== siteOf(top.url);
    if (!frame.lines?.length || (other && !frame.lines.some((line) => line.startsWith('[')))) continue;
    if (frame !== top) lines.push(`Frame from ${siteOf(frame.url)}:`);
    const shown = other ? frame.lines.slice(0, 120) : frame.lines;
    if (shown.length < frame.lines.length) frame.cut = true;
    for (const line of shown) lines.push(frame === top ? line : line.replace(/^\[(e\d+)\]/, `[f${frame.frameId}$1]`));
    if (frame.cut) lines.push('(the rest is too long to read here)');
  }
  return { tab: { tabId, url: top.url, title: top.title }, lines, busy: frames.some((frame) => frame.busy) };
}

/** Reads until two readings agree, so a result is what the page settled on. A page that never rests is read as it is. */
export async function readSettled(driver: BrowserDriver, tabId: number, signal?: AbortSignal, limitMs = 5_000): Promise<PageView> {
  const until = Date.now() + limitMs;
  let last: PageView | null = null;
  for (;;) {
    const view = await readPage(driver, tabId, signal).catch((error: BrowserError) => {
      // A page on its way out cannot answer; the next one will.
      if (Date.now() < until && error.code === 'failed') return null;
      throw error;
    });
    if (view && ((!view.busy && last && view.tab.url === last.tab.url && view.lines.join('\n') === last.lines.join('\n')) || Date.now() >= until)) return view;
    last = view;
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
}

const REASONS: Record<string, string> = {
  gone: 'That control is no longer on the page. Read the page again and use a new reference.',
  hidden: 'That control is hidden now. Something has to be opened first.',
  secret: 'That field is for a password, code or card. Only the person may fill it in: ask them to, then go on.',
  covered: 'Something else moved in front of it, so nothing was clicked. Read the page again.',
  changed: 'What it does changed just before the click, so nothing was clicked. Read the page again.',
  moved: 'The page moved the cursor to another field, so nothing was typed. Read the page again.',
  noFocus: 'That does not take text itself. Click it first, then read the page and type into the field that has focus.',
  notFile: 'That is not a file field. Read the page and use the reference of the file picker itself.',
  notPassword: 'That is not a password field any more. Read the page again.',
  apart: 'The two are too far apart to be on the screen together. Make the page taller with size, or use its buttons.',
  notDropdown: 'That is not a dropdown. Click it, then read the page to see its choices.',
};

export async function locate(driver: BrowserDriver, tabId: number, ref: string, signal?: AbortSignal): Promise<Located> {
  const found = await driver.call<Located>('page', { tabId, name: 'locate', ref }, signal);
  if (found.error) throw new BrowserError(found.error, REASONS[found.error] ?? (found.error === 'codoptic' ? 'That page is Codoptic itself.' : 'That control could not be found.'));
  return found;
}

export function assertDone(result: { error?: string; options?: string[] }): void {
  if (!result.error) return;
  throw new BrowserError(result.error, result.error === 'noOption' ? `There is no such choice. The choices are: ${(result.options ?? []).join(' | ')}` : (REASONS[result.error] ?? 'The page would not do that.'));
}

/** What an action changed, in the page's own lines, so the model sees the effect without reading everything again. */
export function changes(before: string[], after: string[], max = 40): string {
  const had = new Map<string, number>();
  for (const line of before) had.set(line, (had.get(line) ?? 0) + 1);
  const added: string[] = [];
  for (const line of after) {
    const left = had.get(line) ?? 0;
    if (left > 0) had.set(line, left - 1);
    else added.push(line);
  }
  const removed = [...had].flatMap(([line, count]) => Array.from({ length: count }, () => line));
  if (!added.length && !removed.length) return '';
  const part = (sign: string, list: string[]) => [...list.slice(0, max).map((line) => `${sign} ${line.slice(0, 300)}`), ...(list.length > max ? [`${sign} … ${list.length - max} more lines`] : [])];
  return [...part('+', added), ...part('-', removed)].join('\n');
}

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

/**
 * Whose each tab is, as "chrome:12". Several runs and helpers share one tab group, and without this each took the others'
 * tabs for its own. `agent` is the context object of one agent, so helpers of one run are told apart too.
 */
const claims = processShared('browserBridge.claims', () => new Map<string, { runId: string; agent: WeakRef<object>; at: number }>());
let claimed = 0;
export function claimTab(runId: string, agent: object, tab: string): void {
  claims.set(tab, { runId, agent: new WeakRef(agent), at: (claimed += 1) });
}
export function tabOwner(runId: string, agent: object, tab: string): 'mine' | 'free' | 'sameRun' | 'other' {
  const claim = claims.get(tab);
  return !claim ? 'free' : claim.agent.deref() === agent ? 'mine' : claim.runId === runId ? 'sameRun' : 'other';
}
/** The tab this agent used last, of those still open. */
export function lastTab(agent: object, open: string[]): string | undefined {
  return open.filter((tab) => claims.get(tab)?.agent.deref() === agent).sort((a, b) => claims.get(b)!.at - claims.get(a)!.at)[0];
}

/** Runs whose page, as last read, waits for something only the person may do there. */
const held = processShared('browserBridge.held', () => new Set<string>());
export const pageHeld = (runId: string) => held.has(runId);
export const setPageHeld = (runId: string, on: boolean) => void (on ? held.add(runId) : held.delete(runId));

export function browserRunEnded(runId: string): void {
  held.delete(runId);
  screenEnded(runId);
  for (const [tab, claim] of claims) if (claim.runId === runId) claims.delete(tab);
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
  /** "reCAPTCHA" and the like, when one waits on the page. */
  check?: string;
  stillMs?: number;
  /** Counts up when something changes its look but not its words. */
  looks?: number;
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
  return { tab: { tabId, url: top.url, title: top.title }, lines, busy: frames.some((frame) => frame.busy), check: top.check, stillMs: top.stillMs, looks: top.looks };
}

/** Reads until two readings agree, so a result is what the page settled on. A page that never rests is read as it is. */
export async function readSettled(driver: BrowserDriver, tabId: number, signal?: AbortSignal, { limitMs = 5_000, before, moreComing = false }: { limitMs?: number; /** The page before a step that ought to change it. */ before?: string[]; /** The step makes the page fetch something, such as suggestions. */ moreComing?: boolean } = {}): Promise<PageView> {
  const began = Date.now();
  const until = began + limitMs;
  const text = (view: PageView) => view.lines.join('\n');
  const was = before?.join('\n');
  const first = moreComing ? await readPage(driver, tabId, signal).then(text, () => '') : '';
  let last: PageView | null = null;
  for (;;) {
    const view = await readPage(driver, tabId, signal).catch((error: BrowserError) => {
      // A page on its way out cannot answer; the next one will.
      if (Date.now() < until && error.code === 'failed') return null;
      throw error;
    });
    if (view) {
      const now = text(view);
      const passed = Date.now() - began;
      const same = last !== null && view.tab.url === last.tab.url && now === text(last);
      // A clock or a counter never rests, so after a while only what is not a number has to agree.
      const calm = same || (last !== null && passed > 1_200 && view.tab.url === last.tab.url && now.replace(/\d+/g, '0') === text(last).replace(/\d+/g, '0'));
      // A page with nothing to use is mostly one that is still drawing, and a step that did nothing yet may still be on its way.
      const early = (passed < 2_500 && now.length < 400 && !view.lines.some((line) => line.startsWith('['))) || (passed < 1_500 && (moreComing ? now === first : now === was));
      if ((calm && !view.busy && !early) || Date.now() >= until) return view;
    }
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
  many: 'More than one part of the page has exactly those words. Use a reference from the last read.',
  noWords: 'Those words are not in it, or not in one piece. Give them exactly as they stand there.',
  notField: 'That holds no text to mark.',
  readOnly: 'That field cannot be typed into. Click it: the page then shows its own way to choose.',
  badValue: 'The browser does not take that value there.',
  inFrame: 'Dragging inside a frame does not work. Look for buttons or keys that move it.',
  noFocus: 'That does not take text itself. Click it first, then read the page and type into the field that has focus.',
  notFile: 'That is not a file field. Read the page and use the reference of the file picker itself.',
  notPassword: 'That is not a password field any more. Read the page again.',
  apart: 'The two are too far apart to be on the screen together. Make the page taller with size, or use its buttons.',
  check: 'That is a check for a person, so only the person may do it. Use action "hand_over" and they are asked at once.',
  notDropdown: 'That is not a dropdown. Click it, then read the page to see its choices.',
};

export async function locate(driver: BrowserDriver, tabId: number, ref: string, signal?: AbortSignal, spot?: { x: number; y: number }): Promise<Located> {
  const found = await driver.call<Located>('page', { tabId, name: 'locate', ref, ...(spot ? { args: [spot] } : {}) }, signal);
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
  if (!added.length && !removed.length) {
    if (before.length === after.length && before.every((line, i) => line === after[i])) return '';
    // Sorted, or moved: the same lines another way round.
    const from = Math.max(0, after.findIndex((line, i) => line !== before[i]));
    return `The order changed. From there it now reads:\n${after.slice(from, from + max).map((line) => line.slice(0, 300)).join('\n')}`;
  }
  const part = (sign: string, list: string[]) => [...list.slice(0, max).map((line) => `${sign} ${line.slice(0, 300)}`), ...(list.length > max ? [`${sign} … ${list.length - max} more lines`] : [])];
  return [...part('+', added), ...part('-', removed)].join('\n');
}

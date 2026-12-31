/**
 * "Point at the preview" on the Codoptic server: which shared tab, the start and stop, and the picks handed to the composer by
 * cursor. The browser is reached through the same driver as every other browser action (lib/browser-bridge), so the sharing
 * rule and the pause hold here too: the extension refuses a tab that is not shared.
 */
import { linkStatus } from '@/lib/browser-bridge/bridge';
import { pickDriver } from '@/lib/browser-bridge/session';
import { BrowserError, type BrowserDriver, type TabBrief } from '@/lib/browser-bridge/types';
import { processShared } from '@/lib/processShared';
import { NO_ADDRESS_MESSAGE, POINTING_EXTENSION, cleanPointed, type Pointed } from './format';

export { NO_ADDRESS_MESSAGE };
import { livePreview } from './preview';

export const NO_TAB_MESSAGE = 'Share the preview tab first. In your browser, open the tab, click the Codoptic button and choose Let Codoptic use this tab.';
const KEEP = 50;

export interface SharedPreviewTab { tabId: number; host: string; title: string; local: boolean }
export type PointedTabs = { status: 'ok'; tabs: SharedPreviewTab[] } | { status: 'noTab' | 'notConnected' | 'old' | 'unsupported'; message: string };

const atLeast = (version: string | undefined, minimum: string) => {
  if (!version) return false;
  const a = version.split('.').map(Number);
  const b = minimum.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  return true;
};
const isLocal = (host: string) => /^(localhost|127\.0\.0\.1|\[::1\]|[^.]+\.localhost)(:\d+)?$/.test(host);
const hostOf = (url: string) => {
  try { return new URL(url).host; } catch { return ''; }
};

/** The bridge words its message for the agent, so a missing browser is said again here for the person who pressed the button. */
const whyNoBrowser = (error: unknown): string =>
  error instanceof BrowserError && error.code !== 'notConnected' ? error.message : 'Your browser is not connected to Codoptic. Open it, or connect it in Settings, Browsers.';

/** The shared tabs, the local preview first. Says why there are none, in words for the screen. */
export async function pointedTabs(): Promise<PointedTabs> {
  let driver: BrowserDriver;
  try {
    driver = pickDriver();
  } catch (error) {
    return { status: 'notConnected', message: whyNoBrowser(error) };
  }
  if (!driver.onTab || driver.browser === 'safari') return { status: 'unsupported', message: 'Safari cannot point at a page. Use Chrome, Edge or Brave.' };
  if (!atLeast(linkStatus(driver.browser).extension, POINTING_EXTENSION)) {
    return { status: 'old', message: `The Codoptic extension in your browser is older than this Codoptic. Open the browser's extensions page, find Codoptic and press its reload button, then try again.` };
  }
  const list = await driver.call<TabBrief[]>('tabs').catch(() => []);
  const tabs = list
    .map((tab) => ({ tabId: tab.tabId, host: hostOf(tab.url), title: tab.title ?? '', local: isLocal(hostOf(tab.url)) }))
    .sort((a, b) => Number(b.local) - Number(a.local));
  if (!tabs.length) return { status: 'noTab', message: NO_TAB_MESSAGE };
  return { status: 'ok', tabs };
}

export const NOT_RUNNING_MESSAGE = 'The app is not running any more, so there is nothing to open. Start it, then try again.';

/** Opens the address this project's server last printed, in a tab of the Codoptic group, so it can be pointed at. */
export async function openPreview(root: string): Promise<{ ok: true; tabId: number; host: string } | { error: string }> {
  const known = await livePreview(root);
  if (!known) return { error: NO_ADDRESS_MESSAGE };
  if (known === 'down') return { error: NOT_RUNNING_MESSAGE };
  let driver: BrowserDriver;
  try {
    driver = pickDriver();
  } catch (error) {
    return { error: whyNoBrowser(error) };
  }
  if (!driver.onTab || driver.browser === 'safari') return { error: 'Safari cannot point at a page. Use Chrome, Edge or Brave.' };
  if (!atLeast(linkStatus(driver.browser).extension, POINTING_EXTENSION)) return { error: 'The Codoptic extension in your browser is older than this Codoptic. Open the browser\'s extensions page, find Codoptic and press its reload button, then try again.' };
  try {
    const tab = await driver.call<TabBrief>('open', { url: known.origin });
    return { ok: true, tabId: tab.tabId, host: hostOf(tab.url || known.origin) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'The browser did not open the preview.' };
  }
}

interface Session {
  driver: BrowserDriver;
  tabId: number;
  picks: Array<{ seq: number; pick: Pointed }>;
  seq: number;
  ended: string | null;
  /** A notice from the browser the composer has not been told yet (say, a frame from another site). */
  notice: string | null;
  off: () => void;
}
const current = processShared('pointing.session', () => ({ session: null as Session | null }));

const randomId = () => Math.random().toString(36).slice(2, 8);

/** Starts the picker on one shared tab. Only one tab at a time. Returns the reason when it cannot start. */
export async function startPointing(tabId: number): Promise<{ ok: true } | { error: string }> {
  await stopPointing();
  const tabs = await pointedTabs();
  if (tabs.status !== 'ok') return { error: tabs.message };
  if (!tabs.tabs.some((tab) => tab.tabId === tabId)) return { error: 'That tab is no longer shared. Pick another, or share it again.' };
  const driver = pickDriver();
  const session: Session = { driver, tabId, picks: [], seq: 0, ended: null, notice: null, off: () => undefined };
  session.off = driver.onTab!(tabId, (message) => {
    if (message.event === 'point') {
      const pick = cleanPointed({ ...(message.pick as object), id: `pt-${session.seq + 1}-${randomId()}` });
      if (!pick) return;
      session.seq += 1;
      session.picks.push({ seq: session.seq, pick: { ...pick, tabId } });
      if (session.picks.length > KEEP) session.picks.shift();
    } else if (message.event === 'pointNotice') {
      session.notice = String(message.why ?? '');
    } else if (message.event === 'pointStopped') {
      session.ended = String(message.why ?? 'stopped');
    } else if (message.event === 'cdpGone') {
      session.ended = 'bridge';
    }
  });
  current.session = session;
  try {
    await driver.call('point', { tabId, on: true });
  } catch (error) {
    session.off();
    current.session = null;
    return { error: error instanceof Error ? error.message : 'The tab could not be pointed at.' };
  }
  return { ok: true };
}

/** The picks after the cursor the composer last saw, and whether pointing is still going. */
export function takePicks(cursor: number): { picks: Pointed[]; next: number; ended: string | null; active: boolean; notice: string | null } {
  const session = current.session;
  if (!session) return { picks: [], next: cursor, ended: null, active: false, notice: null };
  const notice = session.notice;
  session.notice = null;
  return {
    picks: session.picks.filter((p) => p.seq > cursor).map((p) => p.pick),
    next: session.seq,
    ended: session.ended,
    active: session.ended === null,
    notice,
  };
}

/** Turns the picker off on its tab, if one is on. */
export async function stopPointing(): Promise<void> {
  const session = current.session;
  if (!session) return;
  current.session = null;
  session.off();
  await session.driver.call('point', { tabId: session.tabId, on: false }).catch(() => undefined);
}

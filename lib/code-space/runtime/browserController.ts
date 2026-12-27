import { checkOutboundModelTarget } from '@/lib/security/outboundUrl';
import { isOwnServerUrl, ownServerBrowserArgs } from '@/lib/security/ownServer';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { lookup } from 'node:dns/promises';
import { isPublicAddress } from '@/lib/code-space/runtime/mcp/ssrf';
import { openRelay, type Relay } from '@/lib/browser-bridge/relay';
import { pageTestDriver, usesBrowser } from '@/lib/browser-bridge/session';
import { tabSource } from '@/lib/live-view/browserTab';
import { agentTurn, dropSource, sayDoing, showSource } from '@/lib/live-view/hub';
import { pageSource } from '@/lib/live-view/testPage';
import { writeAgentArtifact, type AgentArtifact } from '@/lib/code-space/agent/artifacts';
import { projectStatePath } from '@/lib/code-space/projectStateDir';

/** The part of a browser request this guard reads: its address and the request it redirected from. */
interface RequestHop {
  url(): string;
  redirectedFrom(): RequestHop | null;
}

/** A name that resolves only inside the computer or the home network. A name that does not resolve counts as local. */
async function isLocalOrPrivate(url: URL): Promise<boolean> {
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (net.isIP(host)) return !isPublicAddress(host);
  if (!host.includes('.') || /\.(localhost|local|internal|lan|home|localdomain)$/.test(host)) return true;
  const answers = await lookup(host, { all: true }).catch(() => []);
  return answers.length === 0 || answers.some(({ address }) => !isPublicAddress(address));
}

/** The site part of an address, or '' when it has none. */
function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
}

/**
 * A request a public page started (a link, a subresource or a redirect from one) may not reach a local or private
 * address. The agent's own local page may. A page that has not loaded yet is judged by where its request began.
 */
async function steeredFromPublicPage(request: RequestHop, pageUrl: string, target: URL, opened: ReadonlySet<string>): Promise<boolean> {
  // A sign-in on another site comes back to the app under test, which the agent opened itself.
  if (opened.has(target.origin)) return false;
  let origin = request;
  while (origin.redirectedFrom()) origin = origin.redirectedFrom()!;
  const from = new URL(/^https?:/i.test(pageUrl) ? pageUrl : origin.url());
  if (!/^https?:$/.test(from.protocol)) return false;
  return !(await isLocalOrPrivate(from)) && (await isLocalOrPrivate(target));
}

export interface BrowserSessionSnapshot {
  sessionId: string;
  url: string;
  title: string;
  consoleMessages: string[];
  networkErrors: string[];
  screenshotArtifact?: AgentArtifact;
  /** Where the screenshot file was written, so a caller can read the picture. */
  screenshotPath?: string;
}

/** One console line with its level as the page logged it (Playwright's message type, such as "error" or "warning"). */
export interface BrowserConsoleEntry {
  level: string;
  text: string;
}

interface BrowserSession {
  id: string;
  browser: import('@playwright/test').Browser;
  page: import('@playwright/test').Page;
  runId: string;
  /** Set when the page is a tab in the person's own browser. */
  relay?: Relay;
  /** What the live view calls it. */
  sourceId: string;
  consoleMessages: string[];
  /** The same lines with their levels, kept apart so the run view can show the level in words. */
  consoleEntries: BrowserConsoleEntry[];
  /** How many of consoleEntries the run has already reported, so each line appears once in the timeline. */
  consoleReported: number;
  networkErrors: string[];
  /** Uncaught exceptions the page threw, as their messages. */
  pageErrors: string[];
  /** HTTP responses with a status of 400 or more, as "STATUS METHOD URL". */
  responseErrors: string[];
  /** A file window the page has opened and nobody has answered yet. */
  chooser?: import('@playwright/test').FileChooser;
  createdAt: number;
  lastActiveAt: number;
}

type Launcher = Pick<import('@playwright/test').BrowserType, 'launch'>;

/** Playwright's own Chromium, or the Chrome already on this machine (in a throwaway profile) when that was never downloaded. */
export async function launchBrowser(chromium: Launcher): Promise<import('@playwright/test').Browser> {
  const options = { headless: true, args: ownServerBrowserArgs() };
  try {
    return await chromium.launch(options);
  } catch (error) {
    if (!/Executable doesn't exist/i.test(error instanceof Error ? error.message : '')) throw error;
  }
  try {
    return await chromium.launch({ ...options, channel: 'chrome' });
  } catch {
    throw new Error('No browser is available for the browser tools. Install Google Chrome, or run "npx playwright install chromium" in the Codoptic folder.');
  }
}

type Opened = { browser: import('@playwright/test').Browser; page: import('@playwright/test').Page; relay?: Relay };

async function inOwnBrowser(chromium: Launcher, viewport: { width: number; height: number }): Promise<Opened> {
  const browser = await launchBrowser(chromium);
  return { browser, page: await browser.newPage({ viewport }) };
}

/** A tab in the person's connected browser, driven by the same tests. Null when there is none, or it will not do it. */
async function inPersonsBrowser(chromium: Pick<import('@playwright/test').BrowserType, 'connectOverCDP'>, url: string, viewport: { width: number; height: number }, runId: string): Promise<Opened | null> {
  const driver = pageTestDriver();
  if (!driver) return null;
  let relay: Relay | undefined;
  try {
    relay = await openRelay(driver, url);
    const browser = await chromium.connectOverCDP(relay.endpoint, { timeout: 15_000 });
    const page = browser.contexts()[0]?.pages()[0];
    if (!page) throw new Error('The tab did not answer.');
    await page.setViewportSize(viewport);
    usesBrowser(runId);
    return { browser, page, relay };
  } catch (error) {
    console.warn(`[browser] page check moved to the separate browser: ${error instanceof Error ? error.message.split('\n')[0] : error}`);
    await relay?.close();
    return null;
  }
}

const stepWords = (step: PageStep): string => {
  const what = step.name ? `"${step.name}"` : step.role ?? '';
  if (step.do === 'open') return `Open ${step.path ?? '/'}`;
  if (step.do === 'reload') return 'Reload the page';
  if (step.do === 'press') return `Press ${step.text ?? 'Escape'}`;
  return { click: `Click ${what}`, type: `Fill in ${what}`, choose_file: `Choose a file for ${what}` }[step.do];
};

export interface PageStep {
  do: 'click' | 'type' | 'choose_file' | 'press' | 'reload' | 'open';
  role?: string;
  name?: string;
  /** Which one, when several match; 0 is the first. */
  nth?: number;
  /** What to type or choose, or the key to press. */
  text?: string;
  path?: string;
  file?: { name: string; mimeType: string; buffer: Buffer };
}

/** What a page reported while it loaded, for the screen check: console lines, failed requests and uncaught exceptions. */
export interface BrowserDiagnostics {
  pageUrl: string;
  consoleEntries: BrowserConsoleEntry[];
  networkErrors: string[];
  responseErrors: string[];
  pageErrors: string[];
}

export class BrowserController {
  private readonly sessions = new Map<string, BrowserSession>();

  async open(input: { root: string; runId: string; url: string; viewport?: { width: number; height: number }; capture?: boolean; /** Needs a browser with nothing in it: no sign-ins, no saved state, nobody else's hands. */ clean?: boolean }): Promise<BrowserSessionSnapshot> {
    const { chromium } = await import('@playwright/test');
    const viewport = input.viewport ?? { width: 1440, height: 1000 };
    const { browser, page, relay } = (input.clean ? null : await inPersonsBrowser(chromium, input.url, viewport, input.runId)) ?? (await inOwnBrowser(chromium, viewport));
    const id = `browser:${input.runId}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 7)}`;
    const session: BrowserSession = {
      id,
      browser,
      page,
      runId: input.runId,
      relay,
      sourceId: relay ? `${relay.browser}:${relay.tab.tabId}` : id,
      consoleMessages: [],
      consoleEntries: [],
      consoleReported: 0,
      networkErrors: [],
      pageErrors: [],
      responseErrors: [],
      createdAt: Date.now(),
      lastActiveAt: Date.now(),
    };
    page.on('console', (message) => {
      session.consoleMessages.push(`[${message.type()}] ${message.text()}`);
      session.consoleEntries.push({ level: message.type(), text: message.text() });
      session.lastActiveAt = Date.now();
    });
    page.on('pageerror', (error) => {
      session.pageErrors.push(error.message.slice(0, 500));
      session.lastActiveAt = Date.now();
    });
    page.on('response', (response) => {
      if (response.status() < 400) return;
      session.responseErrors.push(`${response.status()} ${response.request().method()} ${response.url()}`);
      session.lastActiveAt = Date.now();
    });
    // Always listened for: a window opened by a plain click and left unanswered kept every later one from opening.
    page.on('filechooser', (chooser) => {
      session.chooser = chooser;
    });
    page.on('requestfailed', (request) => {
      session.networkErrors.push(`${request.method()} ${request.url()} ${request.failure()?.errorText ?? 'failed'}`);
      session.lastActiveAt = Date.now();
    });
    // Vet every request the page makes, not only the first URL: a redirect or a subresource can point at
    // file: or a cloud-metadata address. data:, blob: and about: carry no network or disk access.
    const opened = new Set([originOf(input.url)].filter(Boolean));
    await page.route('**/*', async (route) => {
      const request = route.request();
      const target = request.url();
      if (/^(data|blob|about):/i.test(target)) return route.continue();
      if (isOwnServerUrl(target) || !(await checkOutboundModelTarget(target)).ok) {
        session.networkErrors.push(`BLOCKED ${target}`);
        return route.abort('blockedbyclient');
      }
      if (await steeredFromPublicPage(request, page.url(), new URL(target), opened)) {
        session.networkErrors.push(`BLOCKED ${target}: a public page cannot reach a local or private address`);
        return route.abort('blockedbyclient');
      }
      return route.continue();
    });
    this.sessions.set(id, session);
    this.show(session, input.url);
    try {
      await page.goto(input.url, { waitUntil: 'networkidle', timeout: 30_000 });
    } catch (error) {
      // A failed navigation left a headless Chromium running with a session nobody holds the id of.
      await this.close(id);
      throw error;
    }
    this.show(session);
    // A caller that settles the page first takes its own screenshot, so this one is optional.
    return this.snapshot(input.root, input.runId, id, input.capture ?? true);
  }

  async click(sessionId: string, selector: string): Promise<BrowserSessionSnapshot | null> {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    await this.turn(session, `Click ${selector}`, selector, true);
    await session.page.click(selector, { timeout: 10_000 });
    session.lastActiveAt = Date.now();
    return this.snapshot('', '', sessionId, false);
  }

  async type(sessionId: string, selector: string, text: string): Promise<BrowserSessionSnapshot | null> {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    await this.turn(session, `Type into ${selector}`, selector);
    await session.page.fill(selector, text, { timeout: 10_000 });
    session.lastActiveAt = Date.now();
    return this.snapshot('', '', sessionId, false);
  }

  async scroll(sessionId: string, x = 0, y = 600): Promise<BrowserSessionSnapshot | null> {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    await this.turn(session, 'Scroll');
    await session.page.mouse.wheel(x, y);
    session.lastActiveAt = Date.now();
    return this.snapshot('', '', sessionId, false);
  }

  async eval(sessionId: string, expression: string): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const value = await session.page.evaluate((source) => {
      // Browser QA runs model-authored snippets in the page context; stringify the bounded result.
      return Function(`"use strict"; return (${source});`)();
    }, expression);
    session.lastActiveAt = Date.now();
    return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  }

  /** What a person can find on the page: its roles, names and text, as a screen reader gives them. */
  async view(sessionId: string): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    session.lastActiveAt = Date.now();
    return session.page.locator('body').ariaSnapshot({ timeout: 10_000 });
  }

  /** Whether the page is waiting for a file. */
  asksForFile(sessionId: string): boolean {
    return Boolean(this.sessions.get(sessionId)?.chooser);
  }

  /** One step a person takes, on a control named as `view` names it. Throws when the control is not there or cannot be used. */
  async act(sessionId: string, step: PageStep): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    session.lastActiveAt = Date.now();
    const { page } = session;
    const timeout = 8_000;
    const target = step.role ? page.getByRole(step.role as Parameters<typeof page.getByRole>[0], step.name ? { name: step.name } : {}).nth(step.nth ?? 0) : undefined;
    await this.turn(session, stepWords(step), target, step.do === 'click' || step.do === 'choose_file');
    if (step.do === 'reload') await page.reload({ waitUntil: 'load', timeout: 30_000 });
    else if (step.do === 'open') await page.goto(new URL(step.path ?? '/', page.url()).href, { waitUntil: 'load', timeout: 30_000 });
    else if (step.do === 'press') await page.keyboard.press(step.text ?? 'Escape');
    else {
      const control = page.getByRole(step.role as Parameters<typeof page.getByRole>[0], step.name ? { name: step.name } : {}).nth(step.nth ?? 0);
      // As a person does it: the button is pressed and the window it opens is answered. Addressed by number, the file went to
      // another part of the page that also takes pictures.
      if (step.do === 'choose_file') {
        if (!session.chooser) {
          await control.click({ timeout });
          for (let waited = 0; waited < 3_000 && !session.chooser; waited += 100) await page.waitForTimeout(100);
        }
        const chooser = session.chooser;
        session.chooser = undefined;
        if (!chooser) throw new Error('Pressing it opened no file window.');
        await chooser.setFiles(step.file!);
      } else if (step.do === 'click') await control.click({ timeout });
      else if ((await control.evaluate((element) => element.tagName, undefined, { timeout })) === 'SELECT') await control.selectOption({ label: step.text ?? '' }, { timeout });
      else await control.fill(step.text ?? '', { timeout });
    }
    await page.waitForLoadState('networkidle', { timeout: 3_000 }).catch(() => undefined);
    await page.waitForTimeout(300);
    return true;
  }

  /** What is on the screen now, as PNG bytes: the part a person sees without scrolling. */
  async picture(sessionId: string): Promise<Buffer | null> {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    session.lastActiveAt = Date.now();
    return session.page.screenshot({ type: 'png' });
  }

  /** From here on the page may read from other sites but send them nothing. */
  async keepWritesAtHome(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const home = new URL(session.page.url()).origin;
    await session.page.route('**/*', async (route) => {
      const request = route.request();
      if (['GET', 'HEAD', 'OPTIONS'].includes(request.method()) || request.url().startsWith(`${home}/`)) return route.fallback();
      session.networkErrors.push(`BLOCKED ${request.method()} ${request.url()}`);
      return route.abort('blockedbyclient');
    });
  }

  async screenshot(root: string, runId: string, sessionId: string, label = 'screenshot'): Promise<BrowserSessionSnapshot | null> {
    return this.snapshot(root, runId, sessionId, true, label);
  }

  console(sessionId: string): { consoleMessages: string[]; networkErrors: string[] } | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return { consoleMessages: [...session.consoleMessages], networkErrors: [...session.networkErrors] };
  }

  /** The console lines logged since the last call for this session, each returned once. Null for an unknown session. */
  takeNewConsole(sessionId: string): BrowserConsoleEntry[] | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    const fresh = session.consoleEntries.slice(session.consoleReported);
    session.consoleReported = session.consoleEntries.length;
    return fresh;
  }

  /**
   * Run a fixed script in the page and return its value. The script is a source string written by Codoptic, never model
   * text, and it must be self-contained: it runs in the page with no access to this module.
   */
  async probe(sessionId: string, source: string): Promise<unknown> {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    session.lastActiveAt = Date.now();
    return session.page.evaluate(source);
  }

  /** What the page reported so far. Null for an unknown session. */
  diagnostics(sessionId: string): BrowserDiagnostics | null {
    const session = this.sessions.get(sessionId);
    if (!session) return null;
    return {
      pageUrl: session.page.url(),
      consoleEntries: [...session.consoleEntries],
      networkErrors: [...session.networkErrors],
      responseErrors: [...session.responseErrors],
      pageErrors: [...session.pageErrors],
    };
  }

  async close(sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session) return false;
    this.sessions.delete(sessionId);
    dropSource(session.runId, session.sourceId);
    await session.browser.close().catch(() => undefined);
    await session.relay?.close();
    return true;
  }

  /** Waits for the person to finish, then shows them what comes next and where. */
  private async turn(session: BrowserSession, words: string, at?: string | import('@playwright/test').Locator, press = false): Promise<void> {
    await agentTurn(session.runId);
    this.show(session);
    const control = typeof at === 'string' ? session.page.locator(at).first() : at;
    const box = control ? await control.boundingBox({ timeout: 1_000 }).catch(() => null) : null;
    sayDoing(session.runId, { words, press, ...(box ? { x: box.x + box.width / 2, y: box.y + box.height / 2 } : {}) });
  }

  private show(session: BrowserSession, url = session.page.url()): void {
    showSource(session.runId, session.relay ? tabSource(session.relay.driver, { ...session.relay.tab, url, title: new URL(url).host }, 'tests') : pageSource(session.sourceId, session.page, url));
  }

  private async snapshot(root: string, runId: string, sessionId: string, capture: boolean, label = 'initial'): Promise<BrowserSessionSnapshot> {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`Unknown browser session: ${sessionId}`);
    session.lastActiveAt = Date.now();
    let screenshotArtifact: AgentArtifact | undefined;
    let screenshotPath: string | undefined;
    if (capture && root && runId) {
      const png = await session.page.screenshot({ fullPage: true, type: 'png' });
      const dir = projectStatePath(root, 'runs', runId.replace(/[^a-zA-Z0-9_.-]+/g, '-'), 'browser');
      await fs.mkdir(dir, { recursive: true });
      screenshotPath = path.join(dir, `${safeLabel(label)}-${Date.now()}.png`);
      await fs.writeFile(screenshotPath, png);
      screenshotArtifact = await writeAgentArtifact({
        projectRoot: root,
        runId,
        kind: 'browser_screenshot',
        content: screenshotPath,
        summary: `Browser screenshot: ${await session.page.title()} ${session.page.url()}`,
      });
    }
    return {
      sessionId,
      url: session.page.url(),
      title: await session.page.title().catch(() => ''),
      consoleMessages: [...session.consoleMessages],
      networkErrors: [...session.networkErrors],
      screenshotArtifact,
      screenshotPath,
    };
  }
}

function safeLabel(label: string): string {
  return label.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'screenshot';
}

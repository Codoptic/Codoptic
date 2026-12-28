// @vitest-environment node
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decide, type ThreadFacts } from '../policy';
import { browserTools, playwrightPage, type Fingerprint, type Launch, type OpenWindow, type PageDriver } from '../tools/browser';
import type { TicTool, ToolAction } from '../tool';

const ctx = { ticId: 't1', via: 'mac' as const };
const tool = (tools: TicTool[], name: string) => {
  const found = tools.find((item) => item.spec.name === name);
  if (!found) throw new Error(`no ${name}`);
  return found;
};

interface FakeControl {
  ref: string;
  fp: Fingerprint;
}

/** A page with no DOM: the controls are given, and every click or fill is recorded. */
function fakeWindow(url: string, title: string, controls: Array<Partial<Fingerprint> & { ref: string }>) {
  const calls: string[] = [];
  let address = url;
  const list: FakeControl[] = controls.map(({ ref, ...fields }) => ({
    ref,
    fp: { tag: 'button', role: 'button', name: '', href: '', formAction: '', inForm: false, inputType: '', autocomplete: '', ...fields },
  }));
  const page: PageDriver = {
    url: () => address,
    title: async () => title,
    goto: async (next) => {
      calls.push(`goto ${next}`);
      address = next;
    },
    visibleText: async () => 'Welcome to the shop',
    controls: async () => list.map((item) => ({ ref: item.ref, role: item.fp.role, name: item.fp.name, href: item.fp.href || undefined })),
    inspect: async (ref) => list.find((item) => item.ref === ref)?.fp ?? null,
    fill: async (ref, value) => {
      calls.push(`fill ${ref} ${value}`);
    },
    click: async (ref) => {
      calls.push(`click ${ref}`);
    },
  };
  return { page, calls, list, closed: 0, close: async function close() { this.closed += 1; } };
}

describe('Tic browser: opening and reading', () => {
  let launches: Array<ReturnType<typeof fakeWindow>>;
  let launch: Launch;

  beforeEach(() => {
    launches = [];
    launch = async () => {
      const window = fakeWindow('https://shop.example/', 'Shop', [
        { ref: 'e1', tag: 'a', role: 'link', name: 'Home', href: 'https://shop.example/home' },
        { ref: 'e2', tag: 'a', role: 'link', name: 'Local', href: 'http://localhost:8080/admin' },
        { ref: 'e3', tag: 'input', role: 'textbox', name: 'Search', inputType: 'text' },
      ]);
      launches.push(window);
      const open: OpenWindow = { page: window.page, close: () => window.close() };
      return open;
    };
  });

  it('judges an open as reaching a public address, and refuses anything private without opening a window', async () => {
    const open = tool(browserTools({ launch }), 'browse_open');
    expect(open.describe({ url: 'https://example.com/a' })).toMatchObject({ kind: 'reach', target: 'https://example.com/a' });
    for (const url of ['http://localhost:3000', 'http://127.0.0.1/', 'file:///etc/hosts', 'https://intranet.internal/', 'javascript:alert(1)']) {
      expect(open.describe({ url }).kind).toBe('read');
      const outcome = await open.run({ url }, ctx);
      expect(outcome.failed).toBe(true);
    }
    expect(launches).toHaveLength(0);
  });

  it('opens a window lazily and reports what it opened as untrusted', async () => {
    const tools = browserTools({ launch });
    expect(launches).toHaveLength(0);
    const outcome = await tool(tools, 'browse_open').run({ url: 'https://shop.example/' }, ctx);
    expect(launches).toHaveLength(1);
    expect(outcome).toMatchObject({ untrusted: true });
    expect(outcome.text).toContain('Address: https://shop.example/');
  });

  it('reads the page as private and untrusted, with only public links as addresses', async () => {
    const outcome = await tool(browserTools({ launch }), 'browse_read').run({}, ctx);
    expect(outcome).toMatchObject({ private: true, untrusted: true, addresses: ['https://shop.example/home'] });
    expect(outcome.text).toContain('[e1] link: "Home" -> https://shop.example/home');
    expect(outcome.text).toContain('[e3] textbox: "Search"');
  });
});

describe('Tic browser: typing into fields', () => {
  let window: ReturnType<typeof fakeWindow>;
  let tools: TicTool[];

  beforeEach(() => {
    window = fakeWindow('https://bank.example/login', 'Sign in', [
      { ref: 'e1', tag: 'input', role: 'textbox', name: 'Email', inputType: 'email', autocomplete: 'username' },
      { ref: 'e2', tag: 'input', role: 'textbox', name: 'Password', inputType: 'password', autocomplete: 'current-password' },
      { ref: 'e3', tag: 'input', role: 'textbox', name: 'Card number', inputType: 'text', autocomplete: 'cc-number' },
      { ref: 'e4', tag: 'input', role: 'textbox', name: 'Security code', inputType: 'text', autocomplete: 'section-pay cc-csc' },
      { ref: 'e5', tag: 'button', role: 'button', name: 'Log in', inForm: true },
    ]);
    tools = browserTools({ launch: async () => ({ page: window.page, close: () => window.close() }) });
  });

  it('never types a password, card or security code, whatever the field is named', async () => {
    await tool(tools, 'browse_read').run({}, ctx);
    const fill = tool(tools, 'browse_fill');
    for (const ref of ['e2', 'e3', 'e4']) {
      expect(await fill.assess!({ ref, text: 'x' })).toMatchObject({ kind: 'never' });
    }
    await tool(tools, 'browse_read').run({}, ctx);
    const outcome = await fill.run({ ref: 'e2', text: 'hunter2' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('person types');
    expect(window.calls.filter((call) => call.startsWith('fill'))).toHaveLength(0);
  });

  it('lets a plain text field be typed into, and runs only on the field that was judged', async () => {
    await tool(tools, 'browse_read').run({}, ctx);
    const fill = tool(tools, 'browse_fill');
    expect(await fill.assess!({ ref: 'e1', text: 'a@example.com' })).toMatchObject({ kind: 'reach', preview: expect.stringContaining('a@example.com') });
    await tool(tools, 'browse_read').run({}, ctx);
    expect((await fill.run({ ref: 'e1', text: 'a@example.com' }, ctx)).failed).toBeUndefined();
    expect(window.calls).toContain('fill e1 a@example.com');
  });

  it('refuses to type when the field changed after it was judged', async () => {
    const fill = tool(tools, 'browse_fill');
    await fill.assess!({ ref: 'e1', text: 'x' });
    window.list[0]!.fp.name = 'Recovery code';
    const outcome = await fill.run({ ref: 'e1', text: 'x' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('changed');
    expect(window.calls.some((call) => call.startsWith('fill'))).toBe(false);
  });

  it('asks before a form button is pressed, naming its words, the page and the address', async () => {
    await tool(tools, 'browse_read').run({}, ctx);
    const click = tool(tools, 'browse_click');
    const action = await click.assess!({ ref: 'e5' });
    expect(action).toMatchObject({ kind: 'send', target: 'bank.example' });
    expect(action.preview).toContain('Log in');
    expect(action.preview).toContain('Sign in');
    expect(action.preview).toContain('https://bank.example/login');
  });
});

describe('Tic browser: clicking', () => {
  it('judges a plain public link as opening an address, and a private one as nothing to do', async () => {
    const window = fakeWindow('https://shop.example/', 'Shop', [
      { ref: 'e1', tag: 'a', role: 'link', name: 'Deals', href: 'https://shop.example/deals' },
      { ref: 'e2', tag: 'a', role: 'link', name: 'Admin', href: 'http://10.0.0.5/admin' },
    ]);
    const tools = browserTools({ launch: async () => ({ page: window.page, close: () => window.close() }) });
    await tool(tools, 'browse_read').run({}, ctx);
    const click = tool(tools, 'browse_click');
    expect(await click.assess!({ ref: 'e1' })).toMatchObject({ kind: 'reach', target: 'https://shop.example/deals' });
    expect((await click.assess!({ ref: 'e2' })).kind).toBe('send');
    await click.run({ ref: 'e2' }, ctx).then((outcome) => expect(outcome.failed).toBe(true));
    expect(window.calls).toHaveLength(0);
  });

  it('lets tabs, menu items, disclosures and summaries change freely only outside a form', async () => {
    const window = fakeWindow('https://shop.example/', 'Shop', [
      { ref: 'e1', tag: 'button', role: 'tab', name: 'Reviews' },
      { ref: 'e2', tag: 'div', role: 'menuitem', name: 'Sort' },
      { ref: 'e3', tag: 'summary', role: 'summary', name: 'More' },
      { ref: 'e4', tag: 'button', role: 'tab', name: 'Pay', inForm: true },
      { ref: 'e5', tag: 'button', role: 'button', name: 'Show more' },
    ]);
    const tools = browserTools({ launch: async () => ({ page: window.page, close: () => window.close() }) });
    await tool(tools, 'browse_read').run({}, ctx);
    const click = tool(tools, 'browse_click');
    for (const ref of ['e1', 'e2', 'e3']) expect((await click.assess!({ ref })).kind).toBe('change');
    expect((await click.assess!({ ref: 'e4' })).kind).toBe('send');
    expect((await click.assess!({ ref: 'e5' })).kind).toBe('send');
  });

  it('presses only the element that was judged, and refuses when it has changed', async () => {
    const window = fakeWindow('https://shop.example/', 'Shop', [{ ref: 'e1', tag: 'button', role: 'button', name: 'Add to basket', inForm: true }]);
    const click = tool(browserTools({ launch: async () => ({ page: window.page, close: () => window.close() }) }), 'browse_click');
    await click.assess!({ ref: 'e1' });
    window.list[0]!.fp.name = 'Buy now';
    const outcome = await click.run({ ref: 'e1' }, ctx);
    expect(outcome.failed).toBe(true);
    expect(window.calls).toHaveLength(0);
  });

  it('presses once the judged element is unchanged', async () => {
    const window = fakeWindow('https://shop.example/', 'Shop', [{ ref: 'e1', tag: 'button', role: 'button', name: 'Add to basket', inForm: true }]);
    const tools = browserTools({ launch: async () => ({ page: window.page, close: () => window.close() }) });
    await tool(tools, 'browse_read').run({}, ctx);
    const click = tool(tools, 'browse_click');
    const action = await click.assess!({ ref: 'e1' });
    expect(action.kind).toBe('send');
    const outcome = await click.run({ ref: 'e1' }, ctx);
    expect(outcome.failed).toBeUndefined();
    expect(window.calls).toEqual(['click e1']);
  });

  it('keeps a link click behind a yes when the conversation holds private data and outside words', () => {
    const tainted: ThreadFacts = { private: true, untrusted: true };
    expect(decide({ tool: 'browse_click', kind: 'reach', input: {}, target: 'https://shop.example/deals' }, tainted).verdict).toBe('ask');
    expect(decide({ tool: 'browse_click', kind: 'reach', input: {}, target: 'https://shop.example/deals' }, { private: false, untrusted: true }).verdict).toBe('allow');
  });
});

describe('Tic browser: the window closes when it is idle', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('closes after the idle time, and opens again on next use', async () => {
    const windows: Array<ReturnType<typeof fakeWindow>> = [];
    const launch: Launch = async () => {
      const window = fakeWindow('https://shop.example/', 'Shop', []);
      windows.push(window);
      return { page: window.page, close: () => window.close() };
    };
    const tools = browserTools({ launch, idleMs: 60_000 });
    await tool(tools, 'browse_read').run({}, ctx);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(windows[0]!.closed).toBe(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(windows[0]!.closed).toBe(1);
    await tool(tools, 'browse_read').run({}, ctx);
    expect(windows).toHaveLength(2);
  });

  it('defaults to fifteen minutes', async () => {
    const window = fakeWindow('https://shop.example/', 'Shop', []);
    const tools = browserTools({ launch: async () => ({ page: window.page, close: () => window.close() }) });
    await tool(tools, 'browse_read').run({}, ctx);
    await vi.advanceTimersByTimeAsync(14 * 60_000);
    expect(window.closed).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000 + 1_000);
    expect(window.closed).toBe(1);
  });
});

/** The browser this Playwright expects, or any other Chromium build already downloaded on this Mac. Null when none. */
function findChromium(): string | undefined {
  try {
    if (existsSync(chromium.executablePath())) return chromium.executablePath();
  } catch {
    // Not in this Playwright's list: look at what is downloaded.
  }
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  const builds = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^chromium-\d+$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => Number(b.slice(9)) - Number(a.slice(9)));
  for (const build of builds) {
    const binary = path.join(root, build, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
    if (existsSync(binary)) return binary;
  }
  return undefined;
}
const CHROMIUM = findChromium();

describe.skipIf(!CHROMIUM)('Tic browser on real headless Chromium, on a local page only', () => {
  let profile: string;

  beforeEach(async () => {
    profile = await mkdtemp(path.join(os.tmpdir(), 'tic-browser-'));
  });
  afterEach(async () => {
    await rm(profile, { recursive: true, force: true });
  });

  it('reads the controls, types into a text field, and refuses a password field', async () => {
    const page = `<!doctype html><title>Test form</title><p>Hello there</p>
      <form action="data:text/html,done"><input id="name" type="text" aria-label="Your name"><input type="password" aria-label="Secret"><button>Send it</button></form>
      <a href="https://example.com/news">News</a>`;
    const launch: Launch = async (dir) => {
      const context = await chromium.launchPersistentContext(dir, { headless: true, executablePath: CHROMIUM });
      const tab = context.pages()[0] ?? (await context.newPage());
      await tab.goto(`data:text/html,${encodeURIComponent(page)}`);
      return { page: playwrightPage(tab), close: () => context.close() };
    };
    const tools = browserTools({ launch, profile: () => profile });
    const read = await tool(tools, 'browse_read').run({}, ctx);
    expect(read.text).toContain('Title: Test form');
    expect(read.text).toContain('Hello there');
    expect(read.addresses).toEqual(['https://example.com/news']);
    const controls = read.text.split('\n').filter((line) => /^\d+\. \[e\d+\]/.test(line));
    const nameRef = /\[(e\d+)\] textbox: "Your name"/.exec(read.text)![1]!;
    const passwordRef = /\[(e\d+)\] textbox: "Secret"/.exec(read.text)![1]!;
    expect(controls.length).toBeGreaterThanOrEqual(3);
    expect(await tool(tools, 'browse_fill').assess!({ ref: passwordRef, text: 'x' })).toMatchObject({ kind: 'never' });
    expect(await tool(tools, 'browse_fill').assess!({ ref: nameRef, text: 'x' })).toMatchObject({ kind: 'reach' });
    await tool(tools, 'browse_fill').assess!({ ref: nameRef, text: 'Ada' });
    const typed = await tool(tools, 'browse_fill').run({ ref: nameRef, text: 'Ada' }, ctx);
    expect(typed.failed).toBeUndefined();
    const again = await tool(tools, 'browse_read').run({}, ctx);
    const nameRefAgain = /\[(e\d+)\] textbox: "Your name"/.exec(again.text)![1]!;
    expect(nameRefAgain).toBeDefined();
  }, 90_000);
});

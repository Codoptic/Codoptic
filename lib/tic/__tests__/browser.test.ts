// @vitest-environment node
import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { decide, type ThreadFacts } from '../policy';
import { browserTools, holdsIn, isCheckFrame, playwrightPage, type Fingerprint, type Launch, type OpenWindow, type PageDriver, type PageScan } from '../tools/browser';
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

  it('keeps one window when the tools are built again for a later turn', async () => {
    const first = tool(browserTools({ launch }), 'browse_open');
    expect((await first.run({ url: 'https://example.com/a' }, ctx)).failed).toBeFalsy();
    const later = browserTools({ launch });
    const read = await tool(later, 'browse_read').run({}, ctx);
    expect(read.failed).toBeFalsy();
    await tool(later, 'browse_open').run({ url: 'https://example.com/b' }, ctx);
    expect(launches).toHaveLength(1);
  });

  it('says what to do when the profile is still held by another Chrome', async () => {
    const held: Launch = async () => {
      throw new Error('browserType.launchPersistentContext: Opening in existing browser session.');
    };
    await expect(tool(browserTools({ launch: held }), 'browse_open').run({ url: 'https://example.com/a' }, ctx)).rejects.toThrow('Quit that Chrome window');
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
    // The page's own link is free with no private data; an address the model wrote is not, once outside words are in.
    expect(decide({ tool: 'browse_click', kind: 'reach', sends: 'link', input: {}, target: 'https://shop.example/deals' }, { private: false, untrusted: true }).verdict).toBe('allow');
    expect(decide({ tool: 'browse_open', kind: 'reach', input: {}, target: 'https://shop.example/deals?d=x' }, { private: false, untrusted: true }).verdict).toBe('ask');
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
  if (!existsSync(root)) return undefined;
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
    // The browser may still be writing as it closes.
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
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
    // A page with a password field is a sign-in page: the person is handed over, so nothing else is typed here.
    expect(read.text.startsWith('Needs the person: A sign-in form')).toBe(true);
    expect(await tool(tools, 'browse_fill').assess!({ ref: nameRef, text: 'x' })).toMatchObject({ kind: 'read' });
    const held = await tool(tools, 'browse_fill').run({ ref: nameRef, text: 'Ada' }, ctx);
    expect(held.failed).toBe(true);
    expect(held.text).toContain('browse_wait');
  }, 90_000);

  it('keeps each table row and repeated card on one line, so a value stays with its row', async () => {
    const card = (name: string, status: string) => `<div class="card"><span><b>${status}</b></span><div>${name}</div></div>`;
    const page = `<!doctype html><title>List</title><h1>My list</h1><p>Two lines<br>of prose</p>
      <div role="table"><div role="row"><div role="cell">Alpha</div><div role="cell">Draft</div></div><div role="row"><div role="cell">Beta</div><div role="cell">Review</div></div></div>
      <section>${card('Gamma', '3 runs')}${card('Delta', '6 drafts')}${card('Epsilon', 'Draft')}</section>`;
    const launch: Launch = async (dir) => {
      const context = await chromium.launchPersistentContext(dir, { headless: true, executablePath: CHROMIUM });
      const tab = context.pages()[0] ?? (await context.newPage());
      await tab.goto(`data:text/html,${encodeURIComponent(page)}`);
      return { page: playwrightPage(tab), close: () => context.close() };
    };
    const read = await tool(browserTools({ launch, profile: () => profile }), 'browse_read').run({}, ctx);
    for (const line of ['- Alpha | Draft', '- Beta | Review', '- 3 runs | Gamma', '- 6 drafts | Delta', '- Draft | Epsilon', 'My list', 'of prose']) {
      expect(read.text).toContain(line);
    }
  }, 90_000);

  it('reads what a press shows, when the page draws it a moment later without loading', async () => {
    const page = `<!doctype html><title>App</title><button onclick="setTimeout(() => { document.querySelector('p').textContent = 'The second view' }, 700)">Next</button><p>The first view</p>`;
    let real: PageDriver | undefined;
    const launch: Launch = async (dir) => {
      const context = await chromium.launchPersistentContext(dir, { headless: true, executablePath: CHROMIUM });
      const tab = context.pages()[0] ?? (await context.newPage());
      await tab.goto(`data:text/html,${encodeURIComponent(page)}`);
      real = playwrightPage(tab);
      return { page: real, close: () => context.close() };
    };
    const tools = browserTools({ launch, profile: () => profile });
    const read = await tool(tools, 'browse_read').run({}, ctx);
    await real!.click(/\[(e\d+)\] button: "Next"/.exec(read.text)![1]!);
    expect((await tool(tools, 'browse_read').run({}, ctx)).text).toContain('The second view');
  }, 90_000);

  it('types into a text field on a real page with no sign-in, then reads it back', async () => {
    const page = `<!doctype html><title>Search</title><form><input id="q" type="text" aria-label="Find things"><button>Go</button></form>`;
    const launch: Launch = async (dir) => {
      const context = await chromium.launchPersistentContext(dir, { headless: true, executablePath: CHROMIUM });
      const tab = context.pages()[0] ?? (await context.newPage());
      await tab.goto(`data:text/html,${encodeURIComponent(page)}`);
      return { page: playwrightPage(tab), close: () => context.close() };
    };
    const tools = browserTools({ launch, profile: () => profile });
    const read = await tool(tools, 'browse_read').run({}, ctx);
    expect(read.text.startsWith('Needs the person')).toBe(false);
    const findRef = /\[(e\d+)\] textbox: "Find things"/.exec(read.text)![1]!;
    await tool(tools, 'browse_fill').assess!({ ref: findRef, text: 'Ada' });
    const typed = await tool(tools, 'browse_fill').run({ ref: findRef, text: 'Ada' }, ctx);
    expect(typed.failed).toBeUndefined();
    const again = await tool(tools, 'browse_read').run({}, ctx);
    expect(again.text).toContain('[e1] textbox: "Find things"');
  }, 90_000);

  it('holds for the person on a real page with a password field, and still refuses to type into it', async () => {
    const page = `<!doctype html><title>Log in</title><form><input type="email" autocomplete="username"><input type="password" autocomplete="current-password"></form>`;
    const launch: Launch = async (dir) => {
      const context = await chromium.launchPersistentContext(dir, { headless: true, executablePath: CHROMIUM });
      const tab = context.pages()[0] ?? (await context.newPage());
      await tab.goto(`data:text/html,${encodeURIComponent(page)}`);
      return { page: playwrightPage(tab), close: () => context.close() };
    };
    const tools = browserTools({ launch, profile: () => profile });
    const read = await tool(tools, 'browse_read').run({}, ctx);
    expect(read.text.startsWith('Needs the person: A sign-in form')).toBe(true);
    expect(read.text).toContain('call browse_wait');
  }, 90_000);
});

describe('Tic browser: hand-over to the person', () => {
  const signIn: PageScan = { inputs: [{ type: 'email', autocomplete: 'username' }, { type: 'password', autocomplete: 'current-password' }], frames: [], widgets: 0 };
  const twoStep: PageScan = { inputs: [{ type: 'text', autocomplete: 'one-time-code' }], frames: [], widgets: 0 };
  const captcha: PageScan = { inputs: [], frames: [{ src: 'https://www.google.com/recaptcha/api2/anchor?k=1', visible: true, badge: false }], widgets: 0 };
  const EMPTY: PageScan = { inputs: [], frames: [], widgets: 0 };

  let launch: Launch;
  let window: ReturnType<typeof fakeWindow>;
  const start = (scan: () => PageScan, controls: Array<Partial<Fingerprint> & { ref: string }> = [], waitMs = 5_000) => {
    window = fakeWindow('https://bank.example/login', 'Sign in', controls);
    window.page.scan = async () => scan();
    launch = async () => ({ page: window.page, close: () => window.close() });
    return browserTools({ launch, pollMs: 1, waitMs });
  };

  it('sees a sign-in, a code and a check from field types, autocomplete and known check frames', () => {
    expect(holdsIn(signIn)).toEqual(['sign_in']);
    expect(holdsIn(twoStep)).toEqual(['code']);
    expect(holdsIn(captcha)).toEqual(['check']);
    expect(holdsIn({ inputs: [], frames: [], widgets: 1 })).toEqual(['check']);
  });

  it('does not hold for payment fields, a corner badge, a hidden frame or an ordinary frame', () => {
    expect(holdsIn({ inputs: [{ type: 'text', autocomplete: 'section-pay cc-number' }, { type: 'text', autocomplete: 'cc-csc' }], frames: [], widgets: 0 })).toEqual([]);
    expect(holdsIn({ inputs: [], frames: [{ src: 'https://www.google.com/recaptcha/api2/anchor', visible: true, badge: true }], widgets: 0 })).toEqual([]);
    expect(holdsIn({ inputs: [], frames: [{ src: 'https://www.google.com/recaptcha/api2/anchor', visible: false, badge: false }], widgets: 0 })).toEqual([]);
    expect(holdsIn({ inputs: [], frames: [{ src: 'https://player.example/embed', visible: true, badge: false }], widgets: 0 })).toEqual([]);
  });

  it('matches check frames by host and path, not by an address that only mentions one', () => {
    expect(isCheckFrame('https://www.google.com/recaptcha/api2/anchor?k=1')).toBe(true);
    expect(isCheckFrame('https://newassets.hcaptcha.com/captcha/v1/x')).toBe(true);
    expect(isCheckFrame('https://challenges.cloudflare.com/cdn-cgi/x')).toBe(true);
    expect(isCheckFrame('https://shop.example/?next=https://hcaptcha.com/')).toBe(false);
    expect(isCheckFrame('https://www.google.com/maps')).toBe(false);
    expect(isCheckFrame('not a url')).toBe(false);
  });

  it('browse_read says the person must do it in the Tic window, and to call browse_wait', async () => {
    const tools = start(() => signIn);
    const outcome = await tool(tools, 'browse_read').run({}, ctx);
    expect(outcome.text.startsWith('Needs the person: A sign-in form')).toBe(true);
    expect(outcome.text).toContain('ask the person to sign in in the Tic window');
    expect(outcome.text).toContain('call browse_wait');
  });

  it('a check says the person must do it, and a code says the same', async () => {
    expect((await tool(start(() => captcha), 'browse_read').run({}, ctx)).text).toContain('CAPTCHA');
    expect((await tool(start(() => twoStep), 'browse_read').run({}, ctx)).text).toContain('enter it in the Tic window');
  });

  it('refuses to fill or press while the person must finish, and sends the model to browse_wait', async () => {
    const tools = start(() => signIn, [
      { ref: 'e1', tag: 'input', role: 'textbox', name: 'Email', inputType: 'email', autocomplete: 'username' },
      { ref: 'e2', tag: 'button', role: 'button', name: 'Next', inForm: true },
    ]);
    await tool(tools, 'browse_read').run({}, ctx);
    const fill = tool(tools, 'browse_fill');
    expect(await fill.assess!({ ref: 'e1', text: 'a@example.com' })).toMatchObject({ kind: 'read' });
    expect((await fill.run({ ref: 'e1', text: 'a@example.com' }, ctx)).failed).toBe(true);
    const click = tool(tools, 'browse_click');
    expect((await click.assess!({ ref: 'e2' })).kind).toBe('read');
    const pressed = await click.run({ ref: 'e2' }, ctx);
    expect(pressed.failed).toBe(true);
    expect(pressed.text).toContain('browse_wait');
    expect(window.calls).toHaveLength(0);
  });

  it('browse_wait returns once the person has finished, and says to read the page again', async () => {
    let scans = 2;
    const tools = start(() => (scans-- > 0 ? signIn : EMPTY));
    await tool(tools, 'browse_read').run({}, ctx);
    const outcome = await tool(tools, 'browse_wait').run({}, ctx);
    expect(outcome.failed).toBeUndefined();
    expect(outcome.text).toContain('browse_read');
  });

  it('browse_wait gives up once the wait is over, and says so', async () => {
    const tools = start(() => captcha, [], 30);
    await tool(tools, 'browse_read').run({}, ctx);
    const outcome = await tool(tools, 'browse_wait').run({}, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('five minutes');
  });

  it('browse_wait stops at once when the run is aborted', async () => {
    const tools = start(() => captcha);
    await tool(tools, 'browse_read').run({}, ctx);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 10);
    const outcome = await tool(tools, 'browse_wait').run({}, { ...ctx, signal: controller.signal });
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('Stopped');
  });

  it('browse_wait says so when no page is open', async () => {
    const outcome = await tool(start(() => EMPTY), 'browse_wait').run({}, ctx);
    expect(outcome.failed).toBe(true);
    expect(outcome.text).toContain('No page is open');
    expect(window.calls).toHaveLength(0);
  });

  it('browse_wait is only a read: it changes nothing and needs no yes', () => {
    const wait = tool(start(() => EMPTY), 'browse_wait');
    expect(wait.describe({})).toMatchObject({ kind: 'read' });
    expect(decide({ tool: 'browse_wait', kind: 'read', input: {} }, { private: true, untrusted: true }).verdict).toBe('allow');
  });
});

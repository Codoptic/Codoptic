import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginsScreen } from '../PluginsScreen';
import { CATALOGUE } from '@/lib/plugins/catalogue';
import type { ConnectedApp, PluginsView } from '@/lib/plugins/types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
HTMLDialogElement.prototype.showModal = function show() {
  this.open = true;
};
HTMLDialogElement.prototype.close = function close() {
  this.open = false;
};

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const connected = (over: Partial<ConnectedApp>): ConnectedApp => ({
  id: 'neon',
  name: 'Neon',
  catalogue: CATALOGUE.find((app) => app.id === 'neon') ?? null,
  where: 'https://mcp.neon.tech/mcp',
  state: 'on',
  tools: [{ name: 'run_sql', description: 'Run SQL', kind: 'read', permission: 'allow', alwaysAsks: false }],
  defaults: { read: 'allow', write: 'ask' },
  agents: { code: true, tic: true },
  ...over,
});

const view = (over: Partial<PluginsView> = {}): PluginsView => ({ connected: [connected({})], catalogue: [...CATALOGUE], ...over });

function fetchWith(answer: PluginsView | Record<string, unknown>, posts: unknown[] = []) {
  return vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') {
      posts.push(JSON.parse(String(init.body)));
      return new Response(JSON.stringify({ ok: true, view: answer }), { status: 200 });
    }
    return new Response(JSON.stringify(answer), { status: 200 });
  });
}

async function render(fetcher: unknown) {
  vi.stubGlobal('fetch', fetcher);
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<PluginsScreen />);
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  return container;
}

const cards = (el: HTMLElement) => Array.from(el.querySelectorAll<HTMLElement>('[data-card]'));
const search = (el: HTMLElement) => el.querySelector<HTMLInputElement>('input[type="search"]') as HTMLInputElement;

async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('PluginsScreen: the list', () => {
  it('shows a skeleton while it loads, then the list', async () => {
    let release: (value: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => (release = resolve));
    vi.stubGlobal('fetch', vi.fn(() => pending));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => root?.render(<PluginsScreen />));
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    await act(async () => release(new Response(JSON.stringify(view()), { status: 200 })));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(container.querySelector('[aria-busy="true"]')).toBeNull();
    expect(cards(container).length).toBeGreaterThan(0);
  });

  it('opens with the search field focused, and shows Connected above Add an app', async () => {
    const el = await render(fetchWith(view()));
    expect(document.activeElement).toBe(search(el));
    const headings = Array.from(el.querySelectorAll('h2')).map((h) => h.textContent);
    expect(headings.indexOf('Connected')).toBeLessThan(headings.indexOf('Add an app'));
  });

  it('leaves out the Connected part when nothing is connected', async () => {
    const el = await render(fetchWith(view({ connected: [] })));
    expect(Array.from(el.querySelectorAll('h2')).map((h) => h.textContent)).not.toContain('Connected');
  });

  it('shows a connected app with its state as a word, not only a colour', async () => {
    const el = await render(fetchWith(view()));
    expect(el.textContent).toContain('On');
  });

  it('does not hide the other apps when one app is not answering', async () => {
    const el = await render(fetchWith(view({ connected: [connected({ state: 'failed', says: 'Neon did not answer.' }), connected({ id: 'sentry', name: 'Sentry', state: 'on', catalogue: null, where: 'https://mcp.sentry.dev/mcp' })] })));
    expect(el.textContent).toContain('Not answering');
    expect(el.textContent).toContain('Sentry');
  });

  it('filters by name as a person types, and offers Add by address when nothing matches', async () => {
    const el = await render(fetchWith(view()));
    await type(search(el), 'zzqxw');
    expect(cards(el).filter((card) => card.dataset.kind === 'add')).toHaveLength(0);
    expect(el.textContent).toContain('No app matches');
    expect(Array.from(el.querySelectorAll('button')).some((b) => b.textContent === 'Add by address')).toBe(true);
  });

  it('forgives a small slip in a name', async () => {
    const el = await render(fetchWith(view()));
    await type(search(el), 'nean');
    expect(cards(el).some((card) => card.dataset.id === 'neon')).toBe(true);
  });

  it('filters by category through a chip', async () => {
    const el = await render(fetchWith(view()));
    const chip = Array.from(el.querySelectorAll('button')).find((b) => b.textContent === 'Monitoring');
    await act(async () => chip?.click());
    expect(chip?.getAttribute('aria-pressed')).toBe('true');
    const ids = cards(el).filter((card) => card.dataset.kind === 'add').map((card) => card.dataset.id);
    expect(ids.length).toBeGreaterThan(0);
    expect(ids.every((id) => CATALOGUE.find((app) => app.id === id)?.category === 'Monitoring')).toBe(true);
  });
});

describe('PluginsScreen: keyboard', () => {
  it('moves between cards with the arrow keys', async () => {
    const el = await render(fetchWith(view()));
    const [first, second] = cards(el);
    first?.focus();
    await act(async () => first?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(document.activeElement).toBe(second);
  });
});

describe('PluginsScreen: connecting', () => {
  it('opens the sign-in page in a new tab during the press, before the answer arrives', async () => {
    const tab = { location: { href: '' }, opener: {} as unknown, close: vi.fn() };
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    const posts: unknown[] = [];
    const el = await render(fetchWith(view({ connected: [] }), posts));
    const neon = cards(el).find((card) => card.dataset.id === 'aws') as HTMLElement;
    await act(async () => neon.click());
    const connect = Array.from(document.querySelectorAll('dialog button')).find((b) => b.textContent === 'Connect') as HTMLButtonElement;
    await act(async () => connect.click());
    expect(open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(posts).toEqual([expect.objectContaining({ do: 'connect', id: 'aws' })]);
  });

  it('sends a press once while the first is still on its way', async () => {
    let release: (value: Response) => void = () => {};
    const posts: unknown[] = [];
    vi.spyOn(window, 'open').mockReturnValue(null);
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return new Promise<Response>((resolve) => (release = resolve));
      }
      return new Response(JSON.stringify(view({ connected: [] })), { status: 200 });
    });
    const el = await render(fetcher);
    const card = cards(el).find((c) => c.dataset.id === 'aws') as HTMLElement;
    await act(async () => card.click());
    const connect = Array.from(document.querySelectorAll('dialog button')).find((b) => b.textContent === 'Connect') as HTMLButtonElement;
    await act(async () => connect.click());
    await act(async () => connect.click());
    expect(posts).toHaveLength(1);
    await act(async () => release(new Response(JSON.stringify({ ok: true, view: view({ connected: [] }) }), { status: 200 })));
  });

  it('says the app is on, with the first try, in a polite line', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    const posts: unknown[] = [];
    const after = view({ connected: [connected({})] });
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ ok: true, view: after }), { status: 200 });
      }
      return new Response(JSON.stringify(view({ connected: [] })), { status: 200 });
    });
    const el = await render(fetcher);
    const card = cards(el).find((c) => c.dataset.id === 'neon') as HTMLElement;
    await act(async () => card.click());
    const connect = Array.from(document.querySelectorAll('dialog button')).find((b) => b.textContent === 'Connect') as HTMLButtonElement;
    await act(async () => connect.click());
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(posts).toEqual([expect.objectContaining({ do: 'connect', id: 'neon' })]);
    expect(el.querySelector('[role="status"]')?.textContent).toContain('Neon is on. Try: Find my slowest queries');
  });
});

describe('PluginsScreen: phone chips, links and order', () => {
  const chips = (el: HTMLElement) => el.querySelector<HTMLElement>('[role="group"][aria-label="Categories"]') as HTMLElement;

  afterEach(() => {
    window.history.replaceState(null, '', '/');
    Element.prototype.scrollIntoView = undefined as unknown as typeof Element.prototype.scrollIntoView;
  });

  it('keeps the category chips on one row that scrolls sideways below 768 px', async () => {
    const el = await render(fetchWith(view()));
    const row = chips(el).className.split(/\s+/);
    expect(row).toEqual(expect.arrayContaining(['flex-nowrap', 'overflow-x-auto', 'shrink-0']));
    expect(row).not.toContain('sm:flex-wrap');
    expect(row).toContain('md:flex-wrap');
  });

  it('brings the chosen chip into view', async () => {
    const seen: Element[] = [];
    Element.prototype.scrollIntoView = function scroll() {
      seen.push(this);
    };
    const el = await render(fetchWith(view()));
    const chip = Array.from(el.querySelectorAll('button')).find((b) => b.textContent === 'Monitoring') as HTMLElement;
    await act(async () => chip.click());
    expect(seen).toContain(chip);
  });

  it('opens the Connect sheet for the app a link names, and drops the link from the address', async () => {
    window.history.replaceState(null, '', '/plugins?app=sentry');
    await render(fetchWith(view({ connected: [] })));
    expect(document.querySelector('dialog[open]')?.textContent).toContain('Connect Sentry');
    expect(window.location.search).toBe('');
  });

  it('opens the detail of a connected app a link names', async () => {
    window.history.replaceState(null, '', '/plugins?app=neon');
    await render(fetchWith(view()));
    expect(document.querySelector('dialog[open]')?.textContent).toContain('Try asking');
    expect(window.location.search).toBe('');
  });

  it('fills the search with an unknown app a link names, and shows the page', async () => {
    window.history.replaceState(null, '', '/plugins?app=zzqx');
    const el = await render(fetchWith(view({ connected: [] })));
    expect(document.querySelector('dialog[open]')).toBeNull();
    expect(search(el).value).toBe('zzqx');
    expect(window.location.search).toBe('');
  });

  it('puts an app that is not answering first in Connected', async () => {
    const el = await render(
      fetchWith(view({ connected: [connected({ id: 'sentry', name: 'Sentry', state: 'on', catalogue: null, where: 'https://mcp.sentry.dev/mcp' }), connected({ state: 'failed', says: 'Neon did not answer.' })] })),
    );
    const ids = cards(el).filter((card) => card.dataset.kind === 'connected').map((card) => card.dataset.id);
    expect(ids).toEqual(['neon', 'sentry']);
  });
});

describe('PluginsScreen: focus', () => {
  it('puts focus back on the card that opened a sheet when the sheet closes', async () => {
    const el = await render(fetchWith(view()));
    const card = cards(el).find((c) => c.dataset.id === 'neon') as HTMLElement;
    card.focus();
    await act(async () => card.click());
    const close = document.querySelector<HTMLButtonElement>('dialog[open] button[aria-label="Close"]') as HTMLButtonElement;
    await act(async () => close.click());
    await act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });
    expect(document.activeElement).toBe(card);
  });
});

describe('PluginsScreen: the category chips', () => {
  it('is one Tab stop: the chosen chip takes Tab, and the arrow keys move between the others', async () => {
    const el = await render(fetchWith(view()));
    const group = el.querySelector<HTMLElement>('[role="group"][aria-label="Categories"]') as HTMLElement;
    const chips = Array.from(group.querySelectorAll<HTMLButtonElement>('button'));
    expect(chips.filter((chip) => chip.tabIndex === 0).map((chip) => chip.textContent)).toEqual(['All']);
    chips[0]?.focus();
    await act(async () => {
      group.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(chips[1]);
  });
});

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitView } from '@/lib/remote/projectGit';
import { GitPane } from '../GitPane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const project = { id: 'p1', name: 'shop' };
const view = (over: Partial<GitView> = {}): GitView => ({
  repo: 'top',
  branch: 'feature/cart',
  upstream: 'origin/feature/cart',
  ahead: 1,
  behind: 0,
  defaultBranch: 'main',
  hasRemote: true,
  operation: null,
  files: [
    { path: 'src/cart.ts', kind: 'modified', staged: false, untracked: false, added: 3, removed: 1 },
    { path: 'notes final.md', kind: 'new', staged: false, untracked: true, added: 2, removed: 0 },
  ],
  commits: [{ hash: 'abc1234', subject: 'Add cart', author: 'Tester', at: Math.floor(Date.now() / 1000) - 600 }],
  adds: ['Add cart'],
  branches: [{ name: 'feature/cart', current: true }, { name: 'main', current: false }],
  ...over,
});

let answer: (url: string, body: Record<string, unknown> | null) => unknown = () => ({});
let asked: Array<{ url: string; body: Record<string, unknown> | null }> = [];

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  sessionStorage.clear();
  asked = [];
  HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
  HTMLDialogElement.prototype.close = function close() { this.open = false; };
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null;
    asked.push({ url, body });
    const value = answer(url, body);
    return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
const button = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((item) => item.textContent?.trim() === text);
const mount = async () => {
  act(() => root.render(<GitPane project={project} live onSaid={() => {}} />));
  await settle();
};
const posts = () => asked.filter((call) => call.url.endsWith('/git') && call.body);

describe('the git page on the phone', () => {
  it('ticks every changed file, names the count, and waits for a message', async () => {
    answer = (url) => (url.endsWith('/pull') ? { pull: null } : view());
    await mount();
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
    expect(boxes.map((box) => box.checked)).toEqual([true, true]);
    expect(button('Commit 2 files')?.disabled).toBe(true);
    const text = document.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Add the cart');
      text.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(button('Commit 2 files')?.disabled).toBe(false);
    expect(sessionStorage.getItem('codoptic.git.message:p1')).toBe('Add the cart');
    expect(document.body.textContent).toContain('Pull');
    expect(document.body.textContent).toContain('Push 1');
  });

  it('offers to start git in a folder that has none', async () => {
    answer = (url, body) => (body?.do === 'init' ? { ok: true, said: 'Git is started here. Nothing is committed yet.' } : view({ repo: 'none' }));
    await mount();
    expect(document.body.textContent).toContain('This folder is not a git repository.');
    act(() => button('Start git here')!.click());
    await settle();
    expect(posts().at(-1)?.body).toMatchObject({ do: 'init' });
    expect(typeof posts().at(-1)?.body?.requestId).toBe('string');
  });

  it('commits only the files still ticked', async () => {
    answer = (url, body) => (body?.do === 'commit' ? { ok: true, said: 'Committed 1 file as abc1234.', hash: 'abc1234' } : url.endsWith('/pull') ? { pull: null } : view());
    await mount();
    act(() => {
      document.querySelector<HTMLInputElement>('input[aria-label="Commit notes final.md"]')!.click();
    });
    const text = document.querySelector('textarea')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(text, 'Cart only');
      text.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => button('Commit 1 file')!.click());
    await settle();
    expect(posts().find((call) => call.body?.do === 'commit')?.body).toMatchObject({ files: ['src/cart.ts'], message: 'Cart only' });
  });

  it('asks before pushing the default branch, then pushes it when confirmed', async () => {
    answer = (url, body) => {
      if (body?.do === 'push' && body.confirmDefault) return { ok: true, said: 'Pushed main to origin.' };
      if (body?.do === 'push') return { ok: false, code: 'confirm_default', said: 'main is the default branch. Push it?' };
      return url.endsWith('/pull') ? { pull: null } : view({ branch: 'main', ahead: 2, defaultBranch: 'main' });
    };
    await mount();
    act(() => button('Push 2')!.click());
    await settle();
    expect(document.body.textContent).toContain('Push main?');
    act(() => button('Push main')!.click());
    await settle();
    expect(posts().at(-1)?.body).toMatchObject({ do: 'push', confirmDefault: true });
  });

  it('confirms a discard before sending it, and cancel sends nothing', async () => {
    answer = (url) => (url.endsWith('/pull') ? { pull: null } : view());
    await mount();
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Discard src/cart.ts"]')!.click());
    expect(document.body.textContent).toContain('Discard changes to src/cart.ts?');
    act(() => button('Cancel')!.click());
    await settle();
    expect(posts().some((call) => call.body?.do === 'discard')).toBe(false);
  });

  it('says what a refused push said, in words', async () => {
    answer = (url, body) => (body?.do === 'push' ? { ok: false, code: 'rejected', said: 'Not pushed. The remote has commits you do not have. Pull first, then push.' } : url.endsWith('/pull') ? { pull: null } : view());
    await mount();
    act(() => button('Push 1')!.click());
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('Pull first, then push.');
  });

  it('fills a pull request with only what the branch adds, and offers none when it adds nothing', async () => {
    const older = { hash: 'def5678', subject: 'Already on main', author: 'Tester', at: 1 };
    answer = (url) => (url.endsWith('/pull') ? { pull: null } : view({ commits: [...view().commits, older] }));
    await mount();
    act(() => button('Open a pull request')!.click());
    expect(Array.from(document.querySelectorAll('textarea')).map((box) => box.value)).toContain('- Add cart');
    act(() => root.unmount());
    root = createRoot(host);
    answer = (url) => (url.endsWith('/pull') ? { pull: null } : view({ adds: [] }));
    await mount();
    expect(button('Open a pull request')?.disabled).toBe(true);
    expect(document.body.textContent).toContain('Commit on a new branch first.');
  });

  it('says why a pull request cannot be read, without a stack of text', async () => {
    answer = (url) => (url.endsWith('/pull') ? { pull: null, unavailable: 'The GitHub CLI (gh) is not signed in. Run gh auth login.' } : view());
    await mount();
    expect(document.body.textContent).toContain('The GitHub CLI (gh) is not signed in. Run gh auth login.');
  });
});

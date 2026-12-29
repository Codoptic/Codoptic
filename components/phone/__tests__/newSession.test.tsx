import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewSession } from '../NewSession';
import { matching, signAt } from '../Suggest';

const slashAt = (text: string, caret: number) => signAt('/', text, caret);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const shop = { id: 'p1', name: 'shop', folder: '~/Work' };
const asked: Array<{ url: string; body: Record<string, unknown> | null }> = [];
let refuse = false;
/** What Settings holds on the Mac for new phone sessions. */
let macDefaults: { model: string; effort: string } = { model: '', effort: 'off' };
const answers = (url: string): unknown => {
  if (url.startsWith('/api/phone/settings/models')) return { providers: [], models: [], defaults: macDefaults };
  if (url.startsWith('/api/phone/projects')) return { projects: [shop, { id: 'p2', name: 'notes', folder: '~/Work' }] };
  if (url.startsWith('/api/phone/branches')) return { branches: [{ name: 'main', current: true }, { name: 'next', current: false }] };
  if (url.startsWith('/api/phone/commands')) return { commands: [{ name: 'review', description: 'Looks for faults' }, { name: 'qa-tester', description: 'Tests it' }] };
  if (url.startsWith('/api/phone/folders?')) return { path: '', folders: [{ name: 'Work', path: 'Work', repo: false }], more: false };
  if (url === '/api/phone/folders') return { ok: true, said: 'Made garden.', project: { id: 'p3', name: 'garden', folder: '~' } };
  if (url.startsWith('/api/phone/reviews')) return { id: 'rev-1' };
  if (url.startsWith('/api/phone/sandbox')) return { summary: 'Shell sandbox: on (macOS Seatbelt). Commands can write only in the project.', active: true, mode: 'on' };
  if (url.startsWith('/api/phone/review-eval')) return { code: 2, output: 'Put past changes in .codoptic/review-eval/cases and recorded answers in .codoptic/review-eval/recordings.json.' };
  return refuse ? { ok: false, code: 'no', said: 'It did not start.' } : { ok: true, said: 'Started.', runId: 'run-1' };
};

describe('a new session on the phone', () => {
  let root: Root;
  let host: HTMLDivElement;
  const started = vi.fn();
  const reviewed = vi.fn();
  beforeEach(() => {
    localStorage.clear();
    asked.length = 0;
    refuse = false;
    started.mockClear();
    reviewed.mockClear();
    // The test DOM has no modal dialogs of its own.
    HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify(answers(url)), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  const show = async () => {
    act(() => root.render(<NewSession live full={false} line="live" heardAt={null} onRetry={() => {}} onBack={() => {}} onStarted={started} onSaid={() => {}} onReview={reviewed} />));
    await settle();
  };
  const labelled = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((item) => (item.getAttribute('aria-label') ?? item.textContent) === label)!;
  const press = async (label: string) => { act(() => labelled(label).click()); await settle(); };
  const type = (element: HTMLInputElement | HTMLTextAreaElement, words: string) => act(() => {
    const kind = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLInputElement;
    Object.getOwnPropertyDescriptor(kind.prototype, 'value')!.set!.call(element, words);
    element.setSelectionRange?.(words.length, words.length);
    element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const box = () => host.querySelector('textarea')!;
  const submit = async () => { act(() => { box().closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); await settle(); };
  const startOf = () => asked.find((item) => item.url === '/api/phone/start')?.body;

  it('sends no effort the person did not pick: the Mac default applies, and the phone shows it', async () => {
    macDefaults = { model: '', effort: 'medium' };
    await show();
    expect(host.textContent).toContain('medium effort');
    type(box(), 'Fix the cart');
    await submit();
    expect(startOf()).not.toHaveProperty('effort');
    macDefaults = { model: '', effort: 'off' };
  });

  it('needs only words: the last folder, its branch and Code are chosen already', async () => {
    await show();
    expect(labelled('Folder: shop')).toBeTruthy();
    expect(labelled('Branch: main')).toBeTruthy();
    type(box(), 'Fix the cart');
    await submit();
    expect(startOf()).toEqual({ requestId: expect.any(String), project: 'p1', prompt: 'Fix the cart', mode: 'code' });
    expect(started).toHaveBeenCalledWith('run-1');
  });

  it('renders the first message as markdown while the session is starting', async () => {
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      if (url === '/api/phone/start') return new Promise(() => undefined);
      return new Response(JSON.stringify(answers(url)), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    await show();
    type(box(), 'Fix **the cart**');
    await submit();
    expect(host.querySelector('strong')?.textContent).toBe('the cart');
    expect(host.textContent).not.toContain('**the cart**');
  });

  it('gives the words back when it did not start', async () => {
    refuse = true;
    await show();
    type(box(), 'Fix the cart');
    await submit();
    expect(started).not.toHaveBeenCalled();
    expect(box().value).toBe('Fix the cart');
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('It did not start.');
  });

  it('opens sandbox from /sandbox without starting a session', async () => {
    await show();
    type(box(), '/sandbox');
    await submit();
    await settle();
    expect(document.body.textContent).toMatch(/sandbox/i);
    expect(startOf()).toBeUndefined();
    expect(started).not.toHaveBeenCalled();
  });

  it('scores review cases from /eval-review without starting a session', async () => {
    await show();
    type(box(), '/eval-review');
    await submit();
    await settle();
    expect(document.body.textContent).toMatch(/review-eval\/cases/);
    expect(startOf()).toBeUndefined();
    expect(started).not.toHaveBeenCalled();
  });

  it('starts a review from /review and /security-review without starting a session', async () => {
    await show();
    type(box(), '/review');
    await submit();
    expect(asked.find((item) => item.url === '/api/phone/reviews')?.body).toMatchObject({ projectId: 'p1', source: { kind: 'uncommitted' } });
    expect(startOf()).toBeUndefined();
    expect(started).not.toHaveBeenCalled();
    expect(reviewed).toHaveBeenCalledWith('rev-1');
    type(box(), '/security-review');
    await submit();
    expect(asked.filter((item) => item.url === '/api/phone/reviews').at(-1)?.body).toMatchObject({ projectId: 'p1', source: { kind: 'uncommitted' }, focus: 'security' });
  });

  it('offers commands after a slash and takes more than one', async () => {
    await show();
    type(box(), '/rev');
    expect(host.querySelector('[aria-label="Commands and skills"]')!.textContent).toContain('/review');
    act(() => host.querySelector<HTMLButtonElement>('ul[aria-label="Commands and skills"] button')!.click());
    expect(box().value).toBe('/review ');
    type(box(), '/review the cart /qa');
    act(() => host.querySelector<HTMLButtonElement>('ul[aria-label="Commands and skills"] button')!.click());
    expect(box().value).toBe('/review the cart /qa-tester ');
  });

  it('makes a new project in a folder of the Mac and works there', async () => {
    await show();
    await press('Folder: shop');
    await press('This Mac');
    await press('New project');
    type([...host.querySelectorAll('input')].at(-1)!, 'garden');
    act(() => { host.querySelector('dialog form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    expect(asked.find((item) => item.url === '/api/phone/folders')?.body).toMatchObject({ do: 'create', path: '', name: 'garden' });
    expect(labelled('Folder: garden')).toBeTruthy();
  });

  it('works in its own copy instead of switching the Mac’s branch', async () => {
    await show();
    await press('Branch: main');
    act(() => host.querySelector<HTMLInputElement>('dialog input[role="switch"]')!.click());
    await press('Close');
    type(box(), 'Try it');
    await submit();
    expect(startOf()).toMatchObject({ ownCopy: true });
    expect(startOf()).not.toHaveProperty('branch');
  });
});

describe('the slash at the caret', () => {
  it('is a word of its own, not part of a path or an address', () => {
    expect(slashAt('/', 1)).toEqual({ from: 0, word: '' });
    expect(slashAt('do /Rev', 7)).toEqual({ from: 3, word: 'rev' });
    for (const text of ['src/app', 'https://a.b/c', '/review now']) expect(slashAt(text, text.length)).toBeNull();
  });
  it('puts names that start with it first', () => {
    const named = (name: string) => ({ name, description: '' });
    expect(matching([named('code-review'), named('review')], 'rev').map((item) => item.name)).toEqual(['review', 'code-review']);
  });
});

describe('an own copy stacked on a branch on the phone', () => {
  it('starts the copy from the branch picked, and the Mac folder does not move', async () => {
    localStorage.clear();
    asked.length = 0;
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; };
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return new Response(JSON.stringify(answers(url)), { status: 200, headers: { 'content-type': 'application/json' } });
    });
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const clickText = async (selector: string, text: string) => {
      act(() => [...host.querySelectorAll<HTMLElement>(selector)].find((item) => (item.getAttribute('aria-label') ?? item.textContent)?.trim() === text)!.click());
      await settle();
    };
    act(() => root.render(<NewSession live full={false} line="live" heardAt={null} onRetry={() => {}} onBack={() => {}} onStarted={vi.fn()} onSaid={() => {}} />));
    await settle();
    await clickText('button', 'Branch: main');
    act(() => host.querySelector<HTMLInputElement>('dialog input[role="switch"]')!.click());
    await clickText('button', 'next');
    act(() => {
      const box = host.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Try it');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => { host.querySelector('textarea')!.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
    const start = asked.find((item) => item.url === '/api/phone/start')?.body;
    expect(start).toMatchObject({ ownCopy: true, copyFrom: 'next' });
    expect(start).not.toHaveProperty('branch');
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });
});

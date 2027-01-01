import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CodesignHome } from './CodesignHome';
import { resetDesignListForTests } from '../client/designList';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({ usePathname: () => '/codesign', useRouter: () => ({ push: nav.push }) }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let box: HTMLDivElement;
beforeEach(() => {
  nav.push.mockClear();
  // The list of designs is shared for a few seconds, so each test starts without an answer from the one before.
  resetDesignListForTests();
  box = document.body.appendChild(document.createElement('div'));
});
afterEach(() => {
  box.remove();
  vi.unstubAllGlobals();
});

const flush = () => act(async () => {
  await new Promise((r) => setTimeout(r, 0));
});

function stubList(designs: unknown[]) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (url === '/api/codesign') return Response.json({ designs });
    return Response.json({ error: 'nope' }, { status: 404 });
  }));
}

it('asks what to design in one large box, with the kinds and examples, before anything else', async () => {
  stubList([]);
  const root = createRoot(box);
  await act(async () => root.render(<CodesignHome />));
  await flush();
  expect(box.querySelector('h2')?.textContent).toBe('What would you like to design?');
  expect(box.querySelector('textarea')).not.toBeNull();
  const labels = [...box.querySelectorAll('input[type="radio"]')].map((i) => i.closest('label')?.textContent);
  expect(labels).toEqual(['Auto', 'Slides', 'Document', 'Web page', 'App screens', 'Poster', 'Social picture']);
  expect(box.textContent).toContain('Or start from an example');
  expect(box.textContent).toContain('Designs you make here are kept on this Mac');
  await act(async () => root.unmount());
});

it('fills the box from an example and keeps the example kind', async () => {
  stubList([]);
  const root = createRoot(box);
  await act(async () => root.render(<CodesignHome />));
  await flush();
  const example = [...box.querySelectorAll('button')].find((b) => b.getAttribute('aria-label')?.includes('A pitch deck')) as HTMLButtonElement;
  await act(async () => example.click());
  expect((box.querySelector('textarea') as HTMLTextAreaElement).value).toContain('A pitch deck');
  expect((box.querySelector('input[value="slide"]') as HTMLInputElement).checked).toBe(true);
  await act(async () => root.unmount());
});

it('lists recent designs with a picture of the first board and a search', async () => {
  stubList([{ id: 'abc', title: 'Bakery page', revision: 3, boards: 1, updatedAt: Date.now() }, { id: 'def', title: 'Festival poster', revision: 1, boards: 1, updatedAt: Date.now() }]);
  const root = createRoot(box);
  await act(async () => root.render(<CodesignHome />));
  await flush();
  const img = box.querySelector('img') as HTMLImageElement;
  expect(img.getAttribute('src')).toBe('/api/codesign/abc/export/thumb?v=3');
  const search = box.querySelector('input[type="search"]') as HTMLInputElement;
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setValue.call(search, 'poster');
    search.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(box.textContent).toContain('Festival poster');
  const listed = box.querySelector('section[aria-label="Your designs"]')?.textContent ?? '';
  expect(listed).not.toContain('Bakery page');
  expect(box.querySelectorAll('li > a img').length).toBe(1);
  await act(async () => root.unmount());
});

it('starts a blank phone-sized design and opens it', async () => {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    calls.push(url);
    if (url === '/api/codesign') return Response.json({ designs: [], design: { id: 'blank9', revision: 0, pages: [{ id: 'page-1' }], tokens: [], title: 'Untitled design' } }, { status: 201 });
    return Response.json({ designs: [] });
  }));
  const root = createRoot(box);
  await act(async () => root.render(<CodesignHome />));
  await flush();
  const blankToggle = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Blank') as HTMLButtonElement;
  await act(async () => blankToggle.click());
  const phone = [...box.querySelectorAll('button')].find((b) => b.textContent?.includes('Phone')) as HTMLButtonElement;
  await act(async () => phone.click());
  await flush();
  expect(nav.push).toHaveBeenCalledWith('/codesign/blank9');
  await act(async () => root.unmount());
});

it('shows the blank start near the top, above the examples, and says no model is needed', async () => {
  stubList([]);
  const root = createRoot(box);
  await act(async () => root.render(<CodesignHome />));
  await flush();
  const blank = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Blank') as HTMLButtonElement;
  const examples = [...box.querySelectorAll('h2')].find((h) => h.textContent?.includes('start from an example'));
  expect(examples).toBeDefined();
  // DOCUMENT_POSITION_FOLLOWING (4): the examples heading comes after the blank button.
  expect(blank.compareDocumentPosition(examples!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(box.textContent).toContain('Nothing is sent to a model');
  await act(async () => root.unmount());
});

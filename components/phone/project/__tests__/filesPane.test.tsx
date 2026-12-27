import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FilesPane } from '../FilesPane';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HASH = 'a'.repeat(64);
const listing = { path: '', leftOut: 1, entries: [
  { name: 'src', path: 'src', type: 'dir', size: 0, modifiedAt: Date.now() },
  { name: 'README.md', path: 'README.md', type: 'file', size: 12, modifiedAt: Date.now() },
] };
const file = { kind: 'text', path: 'README.md', content: 'hello\nworld', hash: HASH, size: 11, modifiedAt: Date.now() };

describe('the files pane', () => {
  let root: Root;
  let host: HTMLDivElement;
  let posts: Array<Record<string, unknown>>;
  let answerSave: () => Response;

  beforeEach(() => {
    // A draft left by one case would be put back in the next, as the pane does after a lock.
    sessionStorage.clear();
    posts = [];
    answerSave = () => Response.json({ ok: true, said: 'Saved.', hash: 'b'.repeat(64), undoId: '11111111-1111-4111-8111-111111111111' });
    HTMLDialogElement.prototype.showModal = function show() { this.open = true; };
    HTMLDialogElement.prototype.close = function close() { this.open = false; };
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        return answerSave();
      }
      if (url.includes('read=1')) return Response.json(file);
      return Response.json(listing);
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  });

  const render = () => act(async () => { root.render(<FilesPane key="p1" project={{ id: 'p1', name: 'Atlas' }} live onSaid={() => undefined} />); });
  const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  const button = (label: string) => [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === label || node.getAttribute('aria-label') === label) as HTMLButtonElement | undefined;
  /** Waits until a control is on screen, so a slow answer from the fake Mac does not race the test. */
  const waitFor = async (label: string) => {
    for (let tries = 0; tries < 100 && !button(label); tries++) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
  };
  const tap = async (label: string) => { await waitFor(label); await act(async () => { button(label)!.click(); await new Promise((resolve) => setTimeout(resolve, 0)); }); };
  const type = (text: string) => act(() => {
    const box = document.querySelector('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, text);
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));
  });

  it('lists the folder, shows the secret count, opens a file, edits it and saves it with the hash it read', async () => {
    await render();
    await flush();
    expect(document.body.textContent).toContain('README.md');
    expect(document.body.textContent).toContain('1 secret file is left out');
    await tap('Open README.md');
    await flush();
    expect(document.body.textContent).toContain('hello');
    await tap('Edit');
    type('hello there\nworld');
    await tap('Save');
    await flush();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ do: 'write', path: 'README.md', content: 'hello there\nworld', hash: HASH });
    expect(button('Undo')).toBeTruthy();
  });

  it('a save over a file changed on the Mac is refused, and offers to save mine anyway', async () => {
    answerSave = () => Response.json({ ok: false, code: 'conflict', said: 'It changed on your Mac since you opened it.', currentHash: 'c'.repeat(64) }, { status: 409 });
    await render();
    await flush();
    await tap('Open README.md');
    await flush();
    await tap('Edit');
    type('mine');
    await tap('Save');
    await flush();
    expect(document.body.textContent).toContain('It changed on your Mac');
    expect(button('Save mine anyway')).toBeTruthy();
    await tap('Save mine anyway');
    await flush();
    expect(posts.at(-1)).toMatchObject({ hash: 'c'.repeat(64) });
  });

  it('asks before leaving a file with unsaved text, and keeps the text when told to keep editing', async () => {
    await render();
    await flush();
    await tap('Open README.md');
    await flush();
    await tap('Edit');
    type('unsaved');
    console.log('DBG', document.body.innerHTML.slice(0, 1500));
    await tap('Back to files');
    expect(document.body.textContent).toContain('Leave without saving?');
    await tap('Keep editing');
    expect(document.querySelector('textarea')?.value).toBe('unsaved');
  });
});

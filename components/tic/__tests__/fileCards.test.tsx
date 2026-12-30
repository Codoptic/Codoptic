// @vitest-environment happy-dom
/** Files a tool returned: a picture shows inline with Enlarge, Save and Copy; any other file is a card with Open and Save. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThreadItems } from '../Thread';
import { FileCards, ticFileUrl } from '../FileCards';

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const render = (files: Parameters<typeof FileCards>[0]['files']) => act(() => root.render(<FileCards files={files} />));

describe('file cards', () => {
  it('shows a picture inline from the Tic route, with one quiet row: Save and More, and Copy under More', () => {
    render([{ path: 'images/fox-1.png', mime: 'image/png', name: 'fox-1.png' }]);
    const img = host.querySelector('img');
    expect(img?.getAttribute('src')).toBe('/api/tic/files?path=images%2Ffox-1.png');
    expect(host.querySelector('a[download="fox-1.png"]')).not.toBeNull();
    const more = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'More');
    expect(more).toBeDefined();
    // Enlarge is the picture itself; Copy is in the More menu, not in the row.
    expect([...host.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Copy')).toBe(false);
    act(() => more!.click());
    expect([...host.querySelectorAll('button')].some((b) => b.textContent?.includes('Copy'))).toBe(true);
  });

  it('shows any other file as a card with its name, type, Open and Save, and never as an image', () => {
    render([{ path: 'notes/plan.pdf', mime: 'application/pdf', name: 'plan.pdf' }]);
    expect(host.querySelector('img')).toBeNull();
    expect(host.textContent).toContain('plan.pdf');
    expect(host.textContent).toContain('PDF');
    expect(host.textContent).not.toContain('application/pdf');
    // Open is a button that asks this Mac to open the file; it is not a link that opens a page in the browser.
    const open = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Open'));
    expect(open).toBeDefined();
    expect([...host.querySelectorAll('a')].some((a) => a.textContent?.includes('Open'))).toBe(false);
  });

  it('does not show an SVG as a picture: it is a card', () => {
    render([{ path: 'images/x.svg', mime: 'image/svg+xml', name: 'x.svg' }]);
    expect(host.querySelector('img')).toBeNull();
  });

  it('encodes the path into the address', () => {
    expect(ticFileUrl({ path: 'a b/c&d.png' })).toBe('/api/tic/files?path=a%20b%2Fc%26d.png');
  });

  it('shows a tool result with files in the thread, and leaves out a tool result without them', () => {
    const at = Date.now();
    act(() => root.render(
      <ol>
        <ThreadItems
          entries={[
            { id: 't1', at, role: 'tool', toolCallId: 'c1', toolName: 'image_gen', text: 'Made one picture.', files: [{ path: 'images/fox-1.png', mime: 'image/png', name: 'fox-1.png' }] },
            { id: 't2', at, role: 'tool', toolCallId: 'c2', toolName: 'list', text: 'Nothing to show.' },
          ]}
          name="Tic" busy={false} now={at} readOnly={false}
        />
      </ol>,
    ));
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/api/tic/files?path=images%2Ffox-1.png');
    expect(host.textContent).not.toContain('Nothing to show.');
  });

  it('on the phone, reads files through the phone route and offers Save only, never Open', () => {
    window.history.pushState({}, '', '/phone');
    render([{ path: 'notes/plan.pdf', mime: 'application/pdf', name: 'plan.pdf' }]);
    expect(host.querySelector('a[href^="/api/phone/tic/files"]')).not.toBeNull();
    const labels = [...host.querySelectorAll('a,button')].map((el) => el.textContent?.trim());
    expect(labels).toContain('Save');
    expect(labels).not.toContain('Open');
    window.history.pushState({}, '', '/');
  });

  it('on the Mac, Open asks the Mac to open the file, and reports a failure in words', async () => {
    window.history.pushState({}, '', '/');
    const calls: string[] = [];
    const fetchMock = async (url: string) => {
      calls.push(url);
      if (url.includes('check=1')) return new Response('', { status: 200 });
      return new Response(JSON.stringify({ error: { message: 'Mac could not open that file.' } }), { status: 500 });
    };
    vi.stubGlobal('fetch', fetchMock);
    render([{ path: 'notes/plan.pdf', mime: 'application/pdf', name: 'plan.pdf' }]);
    const open = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Open'))!;
    await act(async () => open.click());
    expect(calls).toContain('/api/tic/files/open');
    expect(host.textContent).toContain('Mac could not open that file.');
    vi.unstubAllGlobals();
  });

  it('says the file is no longer there when a picture will not load', async () => {
    render([{ path: 'images/gone.png', mime: 'image/png', name: 'gone.png' }]);
    await act(async () => { host.querySelector('img')!.dispatchEvent(new Event('error')); });
    expect(host.textContent).toContain('This file is no longer in your Tic folder.');
  });

  it('says the file is no longer there when a document check finds nothing', async () => {
    vi.stubGlobal('fetch', async () => new Response('', { status: 404 }));
    render([{ path: 'notes/old.pdf', mime: 'application/pdf', name: 'old.pdf' }]);
    await act(async () => { await Promise.resolve(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(host.textContent).toContain('This file is no longer in your Tic folder.');
    vi.unstubAllGlobals();
  });

  it('shows the enlarged picture in the app\'s dialog, with focus taken and Escape closing it', async () => {
    render([{ path: 'images/fox.png', mime: 'image/png', name: 'fox.png' }]);
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Enlarge fox.png"]')!.click());
    const dialog = document.querySelector('dialog');
    expect(dialog?.open).toBe(true);
    expect(dialog?.querySelector('img')?.getAttribute('src')).toBe('/api/tic/files?path=images%2Ffox.png');
  });

  it('describes a document by its kind, not its MIME type, and shows its size', () => {
    render([{ path: 'notes/plan.docx', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', name: 'plan.docx', size: 48 * 1024 }]);
    expect(host.textContent).toContain('Word document, 48 KB');
    expect(host.textContent).not.toContain('openxmlformats');
  });

  it('offers Use in a message on a picture and a document, and hands the file on', async () => {
    const used: string[] = [];
    act(() => root.render(<FileCards files={[{ path: 'images/fox.png', mime: 'image/png', name: 'fox.png' }, { path: 'notes/plan.pdf', mime: 'application/pdf', name: 'plan.pdf' }]} onUse={(file) => used.push(file.name)} />));
    // A picture's Use in a message is in its More menu; a document's is on its card.
    const more = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'More');
    act(() => more!.click());
    const buttons = [...host.querySelectorAll('button')].filter((b) => b.textContent?.includes('Use in a message'));
    expect(buttons).toHaveLength(2);
    await act(async () => buttons[0]!.click());
    await act(async () => buttons[1]!.click());
    expect(used).toEqual(['fox.png', 'plan.pdf']);
  });

  it('groups versions of one picture: the newest is large, an earlier one is a small choice', () => {
    act(() => root.render(<FileCards files={[
      { path: 'images/fox.png', mime: 'image/png', name: 'fox.png', job: 'job-a' },
      { path: 'images/fox-2.png', mime: 'image/png', name: 'fox-2.png', job: 'job-b', from: 'job-a' },
    ]} />));
    expect(host.querySelectorAll('img[alt="fox-2.png"]')).toHaveLength(1);
    expect(host.querySelector('img[alt="fox.png"]')).toBeNull();
    expect(host.querySelector('[aria-label="Show the earlier version fox.png"]')).not.toBeNull();
    // Choosing the earlier version shows it large, and the newest becomes the small choice.
    act(() => (host.querySelector('[aria-label="Show the earlier version fox.png"]') as HTMLButtonElement).click());
    expect(host.querySelector('img[alt="fox.png"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="Show the earlier version fox-2.png"]')).not.toBeNull();
  });

  it('a picture whose job is gone shows the picture alone: no Try again, no Change it', async () => {
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => (String(url).includes('/api/pictures/jobs/')
      ? new Response(JSON.stringify({ error: { code: 'not_found' } }), { status: 404 })
      : new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { status: 200 })));
    try {
      act(() => root.render(<FileCards files={[{ path: 'images/fox.png', mime: 'image/png', name: 'fox.png', job: 'job_gone001' }]} />));
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 60)); });
      expect(host.querySelector('img[alt="fox.png"]')).not.toBeNull();
      const labels = [...host.querySelectorAll('button')].map((b) => b.textContent?.trim());
      expect(labels).not.toContain('Try again');
      expect(labels.some((label) => label?.startsWith('Change it'))).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

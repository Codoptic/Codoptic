import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fullLink, isOlder, SharePanel } from './SharePanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
  vi.unstubAllGlobals();
});

const WORDS = 'Anyone with this link can see these boards and comment. It works while this Mac is awake and Codoptic is open.';

describe('SharePanel', () => {
  it('shows the plain words before any link, and no link yet', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      design: { id: 'd', title: 'T', revision: 2, boards: [{ id: 'b1', name: 'One', kind: 'screen' }] },
      links: [],
      remote: { on: true, address: 'https://share.example.test' },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    await act(async () => root.render(<SharePanel designId="d" boardId="b1" />));
    await act(async () => Promise.resolve());
    expect(host.textContent).toContain(WORDS);
    expect(host.querySelector('input[aria-label="New link"]')).toBeNull();
    const create = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Create link');
    expect(create).toBeDefined();
  });

  it('asks for remote access first when it is off', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      design: { id: 'd', title: 'T', revision: 2, boards: [{ id: 'b1', name: 'One', kind: 'screen' }] },
      links: [],
      remote: { on: false, address: null },
    }), { status: 200, headers: { 'content-type': 'application/json' } })));
    await act(async () => root.render(<SharePanel designId="d" boardId="b1" />));
    await act(async () => Promise.resolve());
    expect(host.textContent).toContain('Turn on remote access first');
    const create = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Create link') as HTMLButtonElement;
    expect(create.disabled).toBe(true);
  });

  it('builds the full link from the public address and the path', () => {
    expect(fullLink('https://share.example.test/', '/d/abc#key')).toBe('https://share.example.test/d/abc#key');
    expect(fullLink(null, '/d/abc#key')).toBeNull();
  });

  it('says a link is older only while it is open and the design has changed', () => {
    const base = { id: 'x', title: 'T', createdAt: 0, expiresAt: null, snapshotAt: 0, boards: 1, lastViewAt: null, views: 0, canCopy: true };
    expect(isOlder({ ...base, revision: 1, endedAt: null }, 2)).toBe(true);
    expect(isOlder({ ...base, revision: 2, endedAt: null }, 2)).toBe(false);
    expect(isOlder({ ...base, revision: 1, endedAt: 5 }, 2)).toBe(false);
  });
});

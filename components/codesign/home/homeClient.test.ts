import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyTokensOps, createBlank, createFromBox, OFFER_KEY, renameDesign, thumbUrl } from './homeClient';
import type { Design } from '@/lib/codesign/types';

afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

const design = (id: string, revision = 0): Design => ({ format: 1, id, title: 'Made', revision, pages: [{ id: 'page-1', name: 'Page 1' }], boards: [], notes: [], tokens: [{ name: 'colour-accent', value: '#f00', kind: 'colour', label: 'Accent' }], tweaks: [], states: {}, components: [], comments: [], assets: {}, createdAt: 0, updatedAt: 0 } as Design);

describe('making a design from the box', () => {
  it('asks for words first, and makes nothing for an empty box', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    expect(await createFromBox({ prompt: '   ', kind: 'slide', files: [] })).toEqual({ ok: false, error: 'Write what you would like to design first.' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('makes the design with the kind and a title, keeps the words for the editor, and reports a picture that could not be kept', async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === '/api/codesign') return Response.json({ design: design('abc123') }, { status: 201 });
      if (url.endsWith('/assets')) return Response.json({ error: 'nope' }, { status: 415 });
      return Response.json({}, { status: 404 });
    }));
    const file = new File([new Uint8Array([1, 2])], 'logo.exe', { type: 'application/octet-stream' });
    const out = await createFromBox({ prompt: 'A pitch deck of eight slides', kind: 'slide', files: [file] });
    expect(out).toEqual({ ok: true, id: 'abc123', skipped: ['logo.exe'] });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ kind: 'slide', title: 'A pitch deck of eight slides' });
    expect(sessionStorage.getItem(OFFER_KEY('abc123'))).toBe('A pitch deck of eight slides');
  });

  it('copies the colours and type of a chosen design when one is picked', async () => {
    const source = design('src');
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      if (url === '/api/codesign') return Response.json({ design: design('new1') }, { status: 201 });
      if (url === '/api/codesign/src') return Response.json({ design: source });
      return Response.json({ ok: true });
    }));
    await createFromBox({ prompt: 'Poster', kind: 'poster', files: [], systemFrom: 'src' });
    expect(calls).toContain('/api/codesign/new1/change');
  });
});

describe('the other home actions', () => {
  it('makes a blank design with one board of the chosen size, in the same request, and no change after it', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
      return Response.json({ design: design('blank1') }, { status: 201 });
    }));
    expect(await createBlank('phone')).toEqual({ ok: true, id: 'blank1' });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toMatchObject({ kind: 'empty', size: { label: 'Phone', w: 390, h: 844, kind: 'screen' } });
  });

  it('refuses a blank title and says so', async () => {
    expect(await renameDesign('abc', 0, '   ')).toEqual({ ok: false, error: 'A design needs a name.' });
  });

  it('copies tokens as token operations and makes thumbnail addresses per revision', () => {
    expect(copyTokensOps(design('x'))[0]).toMatchObject({ op: 'token.put', token: { name: 'colour-accent' } });
    expect(thumbUrl('abc', 7)).toBe('/api/codesign/abc/export/thumb?v=7');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fileNameFromDisposition, notesFromHeader, requestExport } from './exportClient';

afterEach(() => vi.unstubAllGlobals());

describe('reading the export response', () => {
  it('prefers the UTF-8 file name and falls back to the plain one', () => {
    expect(fileNameFromDisposition(`attachment; filename="Plan.pdf"; filename*=UTF-8''Caf%C3%A9%20plan.pdf`, 'x')).toBe('Café plan.pdf');
    expect(fileNameFromDisposition('attachment; filename="Plan.pdf"', 'x')).toBe('Plan.pdf');
    expect(fileNameFromDisposition(null, 'Design.pdf')).toBe('Design.pdf');
  });

  it('reads the notes and ignores anything that is not a list of text', () => {
    expect(notesFromHeader(encodeURIComponent(JSON.stringify(['One shape was kept as a picture.'])))).toEqual(['One shape was kept as a picture.']);
    expect(notesFromHeader(encodeURIComponent('{"no":1}'))).toEqual([]);
    expect(notesFromHeader('%E0%A4%A')).toEqual([]);
    expect(notesFromHeader(null)).toEqual([]);
  });
});

describe('requesting an export', () => {
  it('returns the file, its name and its notes', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(new Uint8Array([1, 2, 3]), {
      status: 200,
      headers: { 'Content-Disposition': "attachment; filename*=UTF-8''Deck.pptx", 'X-Export-Notes': encodeURIComponent('["A note."]') },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await requestExport('abc', 'pptx', undefined);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.filename).toBe('Deck.pptx');
    expect(out.notes).toEqual(['A note.']);
    expect(out.blob.size).toBe(3);
    expect(fetchMock.mock.calls[0]?.[1 as never]).toMatchObject({ method: 'POST', body: JSON.stringify({ format: 'pptx' }) });
  });

  it('passes the chosen boards on', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('x', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    await requestExport('abc', 'png', ['b2']);
    expect(fetchMock.mock.calls[0]?.[1 as never]).toMatchObject({ body: JSON.stringify({ format: 'png', boards: ['b2'] }) });
  });

  it('shows the server message for a refusal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'There is no board "x" in this design.' }, { status: 400 })));
    expect(await requestExport('abc', 'pdf', ['x'])).toEqual({ ok: false, cancelled: false, error: 'There is no board "x" in this design.' });
  });

  it('reports a cancel as a cancel, not as an error', async () => {
    const controller = new AbortController();
    vi.stubGlobal('fetch', vi.fn(async () => {
      controller.abort();
      throw new DOMException('aborted', 'AbortError');
    }));
    expect(await requestExport('abc', 'pdf', undefined, controller.signal)).toEqual({ ok: false, cancelled: true, error: 'The export was cancelled.' });
  });

  it('says plainly when Codoptic cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));
    const out = await requestExport('abc', 'pdf', undefined);
    expect(out).toEqual({ ok: false, cancelled: false, error: 'Could not reach Codoptic. Check that it is running on this Mac, then try again.' });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { looksLikeFolder, packFolder, requestWords, sendHandoff, stageHandoff } from './handoffClient';

afterEach(() => vi.unstubAllGlobals());

describe('the hand-off words and folders', () => {
  it('names the package folder in the project, and asks for the brief first', () => {
    expect(packFolder('abc123', '20270101T000000Z')).toBe('codesign-handoff/abc123/20270101T000000Z');
    expect(requestWords(' Login flow ', 'abc123', '20270101T000000Z')).toBe(
      'Build Login flow as described in codesign-handoff/abc123/20270101T000000Z/BRIEF.md. Start with the first screen or slide and check each piece against the design.',
    );
    expect(requestWords('  ', 'abc123', 'S')).toContain('Build this design as described');
  });

  it('accepts an absolute folder and refuses a relative one or one with ..', () => {
    expect(looksLikeFolder('/Users/me/app')).toBe(true);
    expect(looksLikeFolder('C:\\Projects\\app')).toBe(true);
    expect(looksLikeFolder('projects/app')).toBe(false);
    expect(looksLikeFolder('/Users/me/../other')).toBe(false);
    expect(looksLikeFolder('  ')).toBe(false);
  });
});

describe('the hand-off calls', () => {
  it('stages a package without naming a project', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ stamp: '20270101T000000Z', files: ['BRIEF.md'], brief: 'x' }));
    vi.stubGlobal('fetch', fetchMock);
    const out = await stageHandoff('abc');
    expect(out).toEqual({ ok: true, stamp: '20270101T000000Z', files: ['BRIEF.md'], brief: 'x' });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({});
  });

  it('sends the staged package into the folder', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => Response.json({ target: '/p/codesign-handoff/abc/S', files: 3 }));
    vi.stubGlobal('fetch', fetchMock);
    expect(await sendHandoff('abc', 'S', '/p')).toEqual({ ok: true, target: '/p/codesign-handoff/abc/S', files: 3 });
    expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toEqual({ stamp: 'S', projectDir: '/p' });
  });

  it('shows the route message when the folder is refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'The project folder does not exist.' }, { status: 422 })));
    expect(await sendHandoff('abc', 'S', '/nope')).toEqual({ ok: false, error: 'The project folder does not exist.' });
  });
});

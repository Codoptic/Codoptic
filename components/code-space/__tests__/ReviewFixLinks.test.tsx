import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markConversationReviewed, ReviewFixLinks } from '../ReviewFixLinks';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const board = {
  reviews: [
    { id: 'r1', title: 'Uncommitted changes', sessionId: 'conv-1', state: 'done', fix: { state: 'working', sessionId: 'mcp-9-abc' } },
    { id: 'r2', title: 'Other', sessionId: 'conv-2', state: 'done', fix: { state: 'done', sessionId: 'mcp-7-xyz' } },
  ],
};

describe('the conversation links to its fix runs', () => {
  let root: Root;
  let host: HTMLDivElement;
  let fetches: number;
  beforeEach(() => {
    localStorage.clear();
    fetches = 0;
    vi.stubGlobal('fetch', vi.fn(async () => { fetches += 1; return new Response(JSON.stringify(board), { status: 200, headers: { 'Content-Type': 'application/json' } }); }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  it('reads nothing for a conversation that never started a review', async () => {
    await act(async () => { root.render(<ReviewFixLinks sessionId="conv-1" refreshKey={undefined} />); });
    expect(fetches).toBe(0);
  });

  it('shows the fix runs of its own reviews, and links each to its run', async () => {
    markConversationReviewed('conv-1');
    await act(async () => { root.render(<ReviewFixLinks sessionId="conv-1" refreshKey={undefined} />); });
    await act(async () => { await Promise.resolve(); });
    const link = [...document.querySelectorAll('a')].find((a) => a.textContent === 'Open the run');
    expect(link?.getAttribute('href')).toBe('/code?session=mcp-9-abc');
    expect(document.body.textContent).toContain('Fix for Uncommitted changes is running');
    expect(document.body.textContent).not.toContain('Other');
  });

  it('drops the links of one conversation when the page shows another', async () => {
    markConversationReviewed('conv-1');
    await act(async () => { root.render(<ReviewFixLinks sessionId="conv-1" refreshKey={undefined} />); });
    await act(async () => { await Promise.resolve(); });
    expect(document.body.textContent).toContain('Fix for Uncommitted changes is running');
    await act(async () => { root.render(<ReviewFixLinks sessionId="conv-2" refreshKey={undefined} />); });
    await act(async () => { await Promise.resolve(); });
    expect(document.body.textContent).not.toContain('Fix for Uncommitted changes');
  });
});

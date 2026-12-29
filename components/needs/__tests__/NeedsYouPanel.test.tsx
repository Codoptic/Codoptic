import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, children }: { title: string; children?: React.ReactNode }) => (
    <div role="dialog" aria-label={title}>{children}</div>
  ),
}));

import { NeedsYouPanel } from '../NeedsYouPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const LIST = {
  groups: {
    waiting: [{ id: 'approval:t1', group: 'waiting', kind: 'approval', who: 'Code agent in Codoptic', what: 'Run npm test', since: Date.now() - 60_000, at: 1, href: '/code?session=s1', runId: 'r1', sessionId: 's1', decide: { toolCallId: 't1' }, dismissable: false }],
    ready: [],
    wrong: [],
  },
  count: 1,
  unreadable: [],
};

describe('Needs you on the Mac', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    vi.unstubAllGlobals();
  });

  it('approves in place, then the row leaves with a short confirmation', async () => {
    const calls: string[] = [];
    let answered = false;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      if (url.endsWith('/approve')) {
        answered = true;
        return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      // Once answered, the list no longer holds the item, as the server would say.
      return new Response(JSON.stringify(answered ? { groups: { waiting: [], ready: [], wrong: [] }, count: 0, unreadable: [] } : LIST), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<NeedsYouPanel onClose={() => undefined} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const approve = host.querySelector<HTMLButtonElement>('button[aria-label="Approve once"]');
    expect(approve).not.toBeNull();
    await act(async () => approve!.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(calls).toContain('/api/code-space/tool-calls/t1/approve');
    expect(host.textContent).toContain('Approved.');
    expect(host.querySelector('[data-need-row]')).toBeNull();
  });
});

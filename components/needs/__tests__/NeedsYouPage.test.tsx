import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, children }: { title: string; children?: React.ReactNode }) => (
    <div role="dialog" aria-label={title}>{children}</div>
  ),
}));

import { NeedsYouBody, NeedsYouPanel } from '../NeedsYouPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ONE = {
  groups: {
    waiting: [{ id: 'approval:t1', group: 'waiting', kind: 'approval', who: 'Code agent in Codoptic', what: 'Run npm test', since: Date.now() - 60_000, at: 1, href: '/code?session=s1', runId: 'r1', sessionId: 's1', decide: { toolCallId: 't1' }, dismissable: false }],
    ready: [],
    wrong: [],
  },
  count: 1,
  unreadable: [],
};

describe('Needs you as a page', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    vi.unstubAllGlobals();
  });

  function stub(view: unknown) {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(view), { status: 200, headers: { 'content-type': 'application/json' } })));
  }

  async function mount(node: React.ReactElement) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(node));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  }

  it('the page shows what waits, with the one-tap approval for a plain approval', async () => {
    stub(ONE);
    await mount(<NeedsYouBody />);
    expect(host!.textContent).toContain('1 waiting for you');
    expect(host!.textContent).toContain('Run npm test');
    expect(host!.querySelector('button[aria-label="Approve once"]')).not.toBeNull();
  });

  it('with nothing waiting the page says so in plain words', async () => {
    stub({ groups: { waiting: [], ready: [], wrong: [] }, count: 0, unreadable: [] });
    await mount(<NeedsYouBody />);
    expect(host!.textContent).toContain('Nothing needs you');
  });

  it('the dialog offers to open the same list as a page', async () => {
    stub(ONE);
    await mount(<NeedsYouPanel onClose={() => {}} />);
    const link = host!.querySelector('a[href="/needs-you"]');
    expect(link?.textContent).toBe('Open as a page');
  });
});

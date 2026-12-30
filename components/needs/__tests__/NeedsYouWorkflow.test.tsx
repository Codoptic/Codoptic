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

const WAITING = {
  groups: {
    waiting: [{ id: 'workflow-approval:wf-go-1:write-a', group: 'waiting', kind: 'workflow_approval', who: 'Workflow /tidy', what: 'Waiting for your OK to run npm test.', since: Date.now() - 60_000, at: 1, href: '/code?session=s9', runId: 'wf-go-1', sessionId: 's9', resume: { approve: 'write-a' }, dismissable: false }],
    ready: [],
    wrong: [],
  },
  count: 1,
  unreadable: [],
};
const EMPTY = { groups: { waiting: [], ready: [], wrong: [] }, count: 0, unreadable: [] };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Needs you on the Mac: a waiting workflow run', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    vi.unstubAllGlobals();
  });

  async function mount(fetchMock: ReturnType<typeof vi.fn>) {
    vi.stubGlobal('fetch', fetchMock);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<NeedsYouPanel onClose={() => undefined} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    return host;
  }

  it('Approve sends the run id and the step only, and the row leaves with a short line', async () => {
    let resumed = false;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/code-space/workflow-runs/resume') { resumed = true; return json({ ok: true, runId: 'wf-go-1' }, 202); }
      return json(resumed ? EMPTY : WAITING);
    });
    const screen = await mount(fetchMock);
    const button = screen.querySelector<HTMLButtonElement>('button[aria-label="Approve and run"]');
    expect(button).not.toBeNull();
    await act(async () => button!.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const post = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).find(([url]) => url === '/api/code-space/workflow-runs/resume');
    expect(JSON.parse(String(post![1].body))).toEqual({ runId: 'wf-go-1', approve: 'write-a' });
    expect(screen.textContent).toContain('Carrying on the workflow run.');
    expect(screen.querySelector('[data-need-row]')).toBeNull();
  });

  it('a press the server refuses says why, and the row stays', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/code-space/workflow-runs/resume') return json({ ok: false, reason: 'This run is already being carried on.' }, 409);
      return json(WAITING);
    });
    const screen = await mount(fetchMock);
    await act(async () => screen.querySelector<HTMLButtonElement>('button[aria-label="Approve and run"]')!.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(screen.textContent).toContain('This run is already being carried on.');
    expect(screen.querySelector('[data-need-row]')).not.toBeNull();
  });
});

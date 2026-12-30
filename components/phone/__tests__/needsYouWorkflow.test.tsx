import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, children }: { title: string; children?: React.ReactNode }) => (
    <div role="dialog" aria-label={title}>{children}</div>
  ),
}));

import { NeedsYouSheet } from '../NeedsYou';
import type { NeedItem, NeedsYouView } from '@/lib/needsYou/types';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const WAITING: NeedsYouView = {
  groups: {
    waiting: [{ id: 'workflow-approval:wf-ph-1:write-a', group: 'waiting', kind: 'workflow_approval', who: 'Workflow /tidy', what: 'Waiting for your OK to run npm test.', since: Date.now() - 60_000, at: 1, href: '/code?session=s9', runId: 'wf-ph-1', sessionId: 's9', resume: { approve: 'write-a' }, dismissable: false } satisfies NeedItem],
    ready: [],
    wrong: [],
  },
  count: 1,
  unreadable: [],
};
const EMPTY: NeedsYouView = { groups: { waiting: [], ready: [], wrong: [] }, count: 0, unreadable: [] };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Needs you on the phone: a waiting workflow run', () => {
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
    const base = { home: null, onClose: () => undefined, onDecide: () => undefined, onOpenRun: () => undefined, onOpenTic: () => undefined, onOpenReview: () => undefined, onOpenReports: () => undefined };
    await act(async () => root!.render(<NeedsYouSheet {...base} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    return host;
  }

  it('Approve and run posts the run id and the step to the phone route, and the row leaves', async () => {
    let resumed = false;
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/phone/workflow-runs/resume') { resumed = true; return json({ ok: true, runId: 'wf-ph-1' }, 202); }
      return json(resumed ? EMPTY : WAITING);
    });
    const screen = await mount(fetchMock);
    const button = [...screen.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent === 'Approve and run');
    expect(button).toBeDefined();
    await act(async () => button!.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const post = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).find(([url]) => url === '/api/phone/workflow-runs/resume');
    expect(JSON.parse(String(post![1].body))).toEqual({ runId: 'wf-ph-1', approve: 'write-a' });
    expect(screen.textContent).toContain('Carrying on the workflow run.');
    expect(screen.querySelector('[data-need-row]')).toBeNull();
  });
  it('Open on a workflow row shows that workflow on the phone: its steps and what waits, not only the conversation', async () => {
    const onOpenRun = vi.fn();
    const fetchMock = vi.fn(async (url: string) => {
      if (url === '/api/phone/workflow-runs?runId=wf-ph-1') {
        return json({ ok: true, runId: 'wf-ph-1', workflow: 'tidy', status: 'stopped', steps: [{ id: 'write-a', state: 'waiting' }, { id: 'write-b', state: 'done' }], approvals: ['write-a'] });
      }
      return json(WAITING);
    });
    vi.stubGlobal('fetch', fetchMock);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const base = { home: null, onClose: () => undefined, onDecide: () => undefined, onOpenRun, onOpenTic: () => undefined, onOpenReview: () => undefined, onOpenReports: () => undefined };
    await act(async () => root!.render(<NeedsYouSheet {...base} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const open = [...host.querySelectorAll<HTMLButtonElement>('button')].find((candidate) => candidate.textContent === 'Open');
    expect(open).toBeDefined();
    await act(async () => open!.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect((fetchMock.mock.calls as unknown as Array<[string]>).some(([url]) => url === '/api/phone/workflow-runs?runId=wf-ph-1')).toBe(true);
    const sheet = host.querySelector('[aria-label="Workflow /tidy"]');
    expect(sheet).not.toBeNull();
    expect(sheet!.textContent).toContain('Write a');
    expect(sheet!.textContent).toContain('Waiting for your OK');
    expect(sheet!.textContent).toContain('Done');
    expect(onOpenRun).not.toHaveBeenCalled();
  });
});

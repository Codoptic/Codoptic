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

const item = (over: Partial<NeedItem>): NeedItem => ({ id: 'x', group: 'waiting', kind: 'approval', who: 'Code agent in Codoptic', what: 'Run a command', since: Date.now() - 12 * 60_000, at: 1, href: '/code', dismissable: false, ...over });
const view = (waiting: NeedItem[], wrong: NeedItem[] = []): NeedsYouView => ({ groups: { waiting, ready: [], wrong }, count: waiting.length + wrong.length, unreadable: [] });

function respond(body: unknown) {
  return vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } }));
}

describe('Needs you on the phone', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    vi.unstubAllGlobals();
  });

  async function mount(props: Partial<Parameters<typeof NeedsYouSheet>[0]>, body: NeedsYouView) {
    vi.stubGlobal('fetch', respond(body));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const base = { home: null, onClose: () => undefined, onDecide: () => undefined, onOpenRun: () => undefined, onOpenTic: () => undefined, onOpenReview: () => undefined, onOpenReports: () => undefined };
    await act(async () => root!.render(<NeedsYouSheet {...base} {...props} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  }

  it('says nothing needs you when the list is empty', async () => {
    await mount({}, view([]));
    expect(host!.textContent).toContain('Nothing needs you');
  });

  it('groups waiting items with who asks, what, and how long', async () => {
    await mount({}, view([item({ id: 'approval:t1', what: 'Run npm test' })]));
    expect(host!.textContent).toContain('Waiting for an answer');
    expect(host!.textContent).toContain('Run npm test');
    expect(host!.textContent).toContain('Waiting 12 min');
  });

  it('shows a dismiss control only on items that can be waved away', async () => {
    await mount({}, view([], [item({ id: 'failed:r1', group: 'wrong', kind: 'failed', what: 'Build broke', dismissable: true })]));
    expect(host!.textContent).toContain('Went wrong');
    expect(host!.querySelector('button[aria-label^="Dismiss"]')).not.toBeNull();
  });

  it('answers an approval in place with the decision sheet from the home view', async () => {
    const onDecide = vi.fn();
    const need = { id: 't1', kind: 'approval', runId: 'r1', project: 'Codoptic', task: 'x', since: 1, message: { headline: 'Run npm test', body: '' } };
    await mount({ onDecide, home: { needs: [need] } as never }, view([item({ id: 'approval:t1', runId: 'r1' })]));
    const answer = [...host!.querySelectorAll('button')].find((button) => button.textContent === 'Answer');
    await act(async () => answer!.click());
    expect(onDecide).toHaveBeenCalledWith(need);
  });

  it('opens the Tic the row belongs to', async () => {
    const onOpenTic = vi.fn();
    await mount({ onOpenTic }, view([item({ id: 'tic-approval:a1', kind: 'tic_approval', who: 'Tic (Work)', what: 'Send mail', href: '/tic?tic=work', ticId: 'work' })]));
    const open = [...host!.querySelectorAll('button')].find((button) => button.textContent === 'Open');
    await act(async () => open!.click());
    expect(onOpenTic).toHaveBeenCalledWith('work');
  });

  it('a private Tic line is counted, with no button and nothing from the chat', async () => {
    await mount({}, view([item({ id: 'tic-private:secret', kind: 'tic_private', who: 'Tic', what: 'Tic is waiting for you on your Mac', href: '/tic' })]));
    expect(host!.textContent).toContain('Tic is waiting for you on your Mac');
    expect(host!.querySelectorAll('li button').length).toBe(0);
  });
});

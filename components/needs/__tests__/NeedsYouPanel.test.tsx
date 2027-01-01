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

  it('shows a question about a folder in full and takes the answer there, with no link to a page that cannot', async () => {
    const calls: string[] = [];
    const card = { toolCallId: 'trust:abc', tool: 'trust_workspace', reason: 'This folder has instruction files.', target: 'Trust the instruction files in /p', details: [{ label: 'new: AGENTS.md', text: 'Use tabs.' }], hiddenCharacters: 0, requestedAt: 1 };
    const row = { id: 'approval:trust:abc', group: 'waiting', kind: 'approval', who: 'Code agent in p', what: 'Trust these instruction files?', since: Date.now(), at: 1, href: '/runs', risky: true, decide: { toolCallId: 'trust:abc' }, card, dismissable: false };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify(url.endsWith('/approve') ? { trusted: true } : { groups: { waiting: [row], ready: [], wrong: [] }, count: 1, unreadable: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<NeedsYouPanel onClose={() => undefined} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(host.textContent).toContain('Use tabs.');
    expect(host.querySelector('a[href="/runs"]')).toBeNull();
    expect(host.querySelector('button[aria-label="Allow for longer"]')).toBeNull();
    const trust = [...host.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Trust');
    await act(async () => trust!.click());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(calls).toContain('/api/code-space/tool-calls/trust%3Aabc/approve');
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

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const EMPTY = { groups: { waiting: [], ready: [], wrong: [] }, count: 0, unreadable: [] };
  const DISMISSABLE = { groups: { waiting: [], ready: [], wrong: [{ ...LIST.groups.waiting[0], id: 'failed:r1', group: 'wrong', kind: 'failed', what: 'Build broke', dismissable: true, decide: undefined }] }, count: 1, unreadable: [] };

  async function mountWith(fetchImpl: (url: string) => Promise<Response>) {
    vi.stubGlobal('fetch', vi.fn(fetchImpl));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<NeedsYouPanel onClose={() => undefined} />));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    return host;
  }
  const tick = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

  it('keeps the row and says it could not be sent when the request fails with no network', async () => {
    await mountWith(async (url: string) => {
      if (url.endsWith('/approve')) throw new TypeError('Failed to fetch');
      return json(LIST);
    });
    await act(async () => host!.querySelector<HTMLButtonElement>('button[aria-label="Approve once"]')!.click());
    await tick();
    expect(host!.textContent).not.toContain('already answered');
    expect(host!.textContent).toContain('Could not send that');
    expect(host!.querySelector('[data-need-row]')).not.toBeNull();
  });

  it('keeps the row when the server fails, and does not call it answered', async () => {
    await mountWith(async (url: string) => {
      if (url.endsWith('/approve')) return json({ error: 'boom' }, 500);
      return json(LIST);
    });
    await act(async () => host!.querySelector<HTMLButtonElement>('button[aria-label="Approve once"]')!.click());
    await tick();
    expect(host!.textContent).not.toContain('already answered');
    expect(host!.textContent).toContain('Could not send that');
    expect(host!.querySelector('[data-need-row]')).not.toBeNull();
  });

  it('says it was already answered, and removes the row, only when the server says 409', async () => {
    let answered = false;
    await mountWith(async (url: string) => {
      if (url.endsWith('/approve')) { answered = true; return json({ error: 'This approval was already answered.' }, 409); }
      return json(answered ? EMPTY : LIST);
    });
    await act(async () => host!.querySelector<HTMLButtonElement>('button[aria-label="Approve once"]')!.click());
    await tick();
    expect(host!.textContent).toContain('That was already answered.');
    expect(host!.querySelector('[data-need-row]')).toBeNull();
  });

  it('keeps a dismissable row and says so when dismissing fails', async () => {
    await mountWith(async (url: string) => {
      if (url.endsWith('/api/needs-you/dismiss')) return json({ ok: false }, 500);
      return json(DISMISSABLE);
    });
    await act(async () => host!.querySelector<HTMLButtonElement>('button[aria-label^="Dismiss"]')!.click());
    await tick();
    expect(host!.textContent).not.toContain('already answered');
    expect(host!.textContent).toContain('Could not dismiss that');
    expect(host!.querySelector('[data-need-row]')).not.toBeNull();
  });

  it('shows an error with Try again when the list cannot be read, not Loading forever', async () => {
    let fail = true;
    await mountWith(async () => {
      if (fail) throw new TypeError('Failed to fetch');
      return json(LIST);
    });
    expect(host!.textContent).not.toContain('Loading');
    expect(host!.textContent).toContain('Could not load Needs you');
    fail = false;
    const again = [...host!.querySelectorAll('button')].find((button) => button.textContent === 'Try again');
    expect(again).toBeTruthy();
    await act(async () => again!.click());
    await tick();
    expect(host!.querySelector('[data-need-row]')).not.toBeNull();
    expect(host!.textContent).not.toContain('Could not load Needs you');
  });
});

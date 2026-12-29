import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, children }: { title: string; children?: React.ReactNode }) => (
    <div role="dialog" aria-label={title}>{children}</div>
  ),
}));

import { ReportsSheet } from '../Reports';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ITEM = { id: 'r1', title: 'Queues for a small team', question: 'Which queue?', status: 'running', stage: 'researching', createdAt: 1, updatedAt: 2, sourceCount: 0, claimCount: 0 };
const REPORT = { ...ITEM, stopped: false, markdown: '', check: null };

describe('a running report on the phone', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    root = null;
    host = null;
    vi.unstubAllGlobals();
  });

  it('shows a running report on the list, with its stage', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/phone/research') return new Response(JSON.stringify({ reports: [ITEM] }), { status: 200 });
      return new Response(JSON.stringify({ report: REPORT }), { status: 200 });
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<ReportsSheet onClose={() => undefined} />));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(host.textContent).toContain('Reading sources');
  });

  it('renders a report title as markdown', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url === '/api/phone/research') return new Response(JSON.stringify({ reports: [{ ...ITEM, title: 'How **latency** changed' }] }), { status: 200 });
      return new Response(JSON.stringify({ report: REPORT }), { status: 200 });
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    await act(async () => root!.render(<ReportsSheet onClose={() => undefined} />));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(host.querySelector('.phone-words strong')?.textContent).toBe('latency');
    expect(host.textContent).not.toContain('**latency**');
  });

  it('shows the stage, reads the report again while it runs, and says the model is taking a while after 45 seconds with no new progress', async () => {
    const reads: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      reads.push(String(url));
      if (url === '/api/phone/research') return new Response(JSON.stringify({ reports: [ITEM] }), { status: 200 });
      return new Response(JSON.stringify({ report: REPORT }), { status: 200 });
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
    vi.useFakeTimers();
    try {
      await act(async () => root!.render(<ReportsSheet onClose={() => undefined} />));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      await act(async () => host!.querySelector('ul button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
      await act(async () => { await vi.advanceTimersByTimeAsync(0); });
      expect(host.textContent).toContain('Reading sources');
      expect(host.textContent).not.toContain('taking a while');
      const before = reads.filter((url) => url === '/api/phone/research/r1').length;
      await act(async () => { await vi.advanceTimersByTimeAsync(2_100); });
      expect(reads.filter((url) => url === '/api/phone/research/r1').length).toBeGreaterThan(before);
      await act(async () => { await vi.advanceTimersByTimeAsync(45_100); });
      expect(host.textContent).toContain('The model is taking a while');
    } finally {
      vi.useRealTimers();
    }
  });
});

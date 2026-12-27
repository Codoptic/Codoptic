// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/components/ui/Dialog', () => ({
  Dialog: ({ title, actions, children }: { title: string; actions?: React.ReactNode; children?: React.ReactNode }) => (
    <div role="dialog" aria-label={title}>{children}{actions}</div>
  ),
}));

import { ReportsSheet } from '../Reports';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | null = null;
let host: HTMLDivElement | null = null;
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.unstubAllGlobals();
});

const ITEM = { id: 'r1', title: 'Queues for a small team', question: 'Which queue?', status: 'complete', stage: 'done', createdAt: 1, updatedAt: 2, sourceCount: 2, claimCount: 3 };
const REPORT = { ...ITEM, stopped: false, error: undefined, markdown: '# Queues for a small team\n\nUse one queue.', check: null, claimCount: 3, sourceCount: 2 };

/** A line that answers the report list, each report, and a follow-up, and records what was sent. */
function stubLine(followUp: { status: number; body: unknown } = { status: 202, body: { ok: true, said: 'Asked.', id: 'r2' } }) {
  const sent: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    sent.push(`${method} ${url}`);
    if (method === 'POST') return new Response(JSON.stringify(followUp.body), { status: followUp.status });
    if (url === '/api/phone/research') return new Response(JSON.stringify({ reports: [ITEM] }), { status: 200 });
    if (url === '/api/phone/research/r2') return new Response(JSON.stringify({ report: { ...REPORT, id: 'r2', title: 'Follow-up' } }), { status: 200 });
    return new Response(JSON.stringify({ report: REPORT }), { status: 200 });
  }));
  return sent;
}

async function flush() {
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}
const button = (scope: ParentNode, label: string) => Array.from(scope.querySelectorAll('button')).find((item) => item.getAttribute('aria-label') === label || item.textContent?.trim() === label) as HTMLButtonElement | undefined;

async function openReport() {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  await act(async () => root!.render(<ReportsSheet onClose={() => undefined} />));
  await flush();
  await act(async () => host!.querySelector('ul button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  await flush();
  return host;
}

describe('a finished report on the phone', () => {
  it('asks a follow-up on the Mac, then opens the new report', async () => {
    const sent = stubLine();
    const page = await openReport();
    await act(async () => button(page, 'Ask a follow-up')!.click());
    const box = page.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'What about two teams?');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button(page, 'Send the follow-up')!.click());
    await flush();
    expect(sent).toContain('POST /api/phone/research/r1/followup');
    expect(sent).toContain('GET /api/phone/research/r2');
    expect(page.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Follow-up');
  });

  it('shows the plain reason when a follow-up cannot start', async () => {
    stubLine({ status: 409, body: { ok: false, code: 'not_possible', said: 'Wait for this report to finish before asking a follow-up.' } });
    const page = await openReport();
    await act(async () => button(page, 'Ask a follow-up')!.click());
    const box = page.querySelector('textarea')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box, 'Again?');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button(page, 'Send the follow-up')!.click());
    await flush();
    expect(page.querySelector('[role="alert"]')?.textContent).toContain('Wait for this report to finish');
  });

  it('shares the report as Markdown with its day, or copies it where sharing is not there', async () => {
    stubLine();
    const writeText = vi.fn(async (_text: string) => undefined);
    vi.stubGlobal('navigator', { ...navigator, share: undefined, clipboard: { writeText } });
    const page = await openReport();
    await act(async () => button(page, 'Share the report')!.click());
    expect(writeText).toHaveBeenCalledOnce();
    const copied = writeText.mock.calls[0]![0];
    expect(copied).toContain('# Queues for a small team');
    expect(copied).toContain('Researched ');
    expect(page.textContent).toContain('Copied');
  });
});

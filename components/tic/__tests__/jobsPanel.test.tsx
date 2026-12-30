// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { JobsPanel } from '../JobsPanel';
import type { TicJobView } from '@/lib/tic/jobs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const now = Date.UTC(2026, 11, 28, 10, 0);
const base = { kind: 'research' as const, startedAt: now, updatedAt: now, trail: [], canContinue: false };

function render(jobs: TicJobView[], send: (request: unknown) => Promise<unknown>) {
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  act(() => { root.render(<JobsPanel tic={{ id: 'tic_a' } as never} jobs={jobs} live={true} act={send as never} />); });
  return { host, unmount: () => { root.unmount(); host.remove(); } };
}

describe('the jobs page', () => {
  it('shows a running job in plain words, its steps so far, and a Stop button that stops it', async () => {
    const calls: unknown[] = [];
    const jobs: TicJobView[] = [{
      ...base, id: 'job_1', name: 'Office leases', state: 'running', progress: 'Reading the lease terms.',
      trail: [{ at: now, page: 'Leases page', did: 'opened the page', changed: false, next: '' }],
    }];
    const view = render(jobs, async (request) => { calls.push(request); return { ok: true }; });
    expect(view.host.textContent).toContain('Office leases');
    expect(view.host.textContent).toContain('Reading the lease terms.');
    expect(view.host.textContent).toContain('opened the page');
    const stop = [...view.host.querySelectorAll('button')].find((button) => button.textContent?.trim() === 'Stop');
    expect(stop).toBeDefined();
    await act(async () => { stop!.click(); });
    expect(calls).toEqual([{ do: 'job.stop', tic: 'tic_a', id: 'job_1' }]);
    view.unmount();
  });

  it('shows the result of a finished job', () => {
    const jobs: TicJobView[] = [{ ...base, id: 'job_2', name: 'Battery prices', state: 'done', progress: 'Done.', summary: 'Battery prices are down 12%.' }];
    const view = render(jobs, vi.fn(async () => ({ ok: true })));
    expect(view.host.textContent).toContain('Battery prices are down 12%.');
    view.unmount();
  });

  it('offers Continue for a lost job that can safely run again, and says plainly when it cannot', async () => {
    const calls: unknown[] = [];
    const jobs: TicJobView[] = [
      { ...base, id: 'job_3', name: 'Office leases', state: 'lost', progress: 'Read two of five sources.', canContinue: true },
      { ...base, id: 'job_4', name: 'Send invoices', state: 'lost', progress: 'Sent three.', safe: false, canContinue: false },
    ];
    const view = render(jobs, async (request) => { calls.push(request); return { ok: true }; });
    expect(view.host.textContent).toContain('Tic restarted while this was running.');
    expect(view.host.textContent).toContain('What it changed is not known, so it has not run again.');
    const cont = [...view.host.querySelectorAll('button')].filter((button) => button.textContent?.trim() === 'Continue');
    expect(cont).toHaveLength(1);
    await act(async () => { cont[0]!.click(); });
    expect(calls).toEqual([{ do: 'job.continue', tic: 'tic_a', id: 'job_3' }]);
    view.unmount();
  });

  it('a result is written as Markdown: no raw backticks show', () => {
    const jobs: TicJobView[] = [{ ...base, id: 'job_5', name: '120 ledgers and a report', state: 'stopped', progress: 'Stopped.', summary: 'Stopped. 110 files were written. See `trial/report.md`.', canContinue: false }];
    const view = render(jobs, vi.fn(async () => ({ ok: true })));
    expect(view.host.textContent).toContain('Stopped. 110 files were written.');
    expect(view.host.textContent).not.toContain('`');
    expect(view.host.querySelector('code')?.textContent).toBe('trial/report.md');
    view.unmount();
  });

  it('a running goal shows its count from the folder, not a turn number', () => {
    const jobs: TicJobView[] = [{ ...base, id: 'job_6', name: '120 ledgers and a report', kind: 'goal', state: 'running', progress: '64 of 120 ledgers written. Working on the next.', canContinue: false }];
    const view = render(jobs, vi.fn(async () => ({ ok: true })));
    expect(view.host.textContent).toContain('64 of 120 ledgers written.');
    expect(view.host.textContent).not.toContain('Turn 1');
    view.unmount();
  });
});

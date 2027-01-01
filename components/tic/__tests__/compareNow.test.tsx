// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { CompareNow } from '../CompareNow';
import type { AgentComparison } from '@/lib/tic/agents/agentView';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Props = React.ComponentProps<typeof CompareNow>;

function mount(props: Omit<Props, 'ticId' | 'act' | 'live'> & { live?: boolean }, act_: (request: unknown) => Promise<unknown>) {
  const host = document.body.appendChild(document.createElement('div'));
  const root: Root = createRoot(host);
  const render = (next: typeof props) => act(() => { root.render(<CompareNow ticId="tic_a" live={next.live ?? true} act={act_ as never} {...next} />); });
  void render(props);
  return { host, render, unmount: () => { root.unmount(); host.remove(); } };
}

const job = (over: Partial<AgentComparison> = {}): AgentComparison => ({ id: 'job_1', state: 'running', progress: '4 of 10 runs done.', canContinue: false, ...over });
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('Compare on an agent page', () => {
  it('says what is missing before it is pressed, and does not start a comparison', () => {
    const calls: unknown[] = [];
    const view = mount({ comparison: null, examples: 0, hasEarlier: true }, async (request) => { calls.push(request); return { ok: true }; });
    expect(view.host.textContent).toContain('no examples yet');
    const button = [...view.host.querySelectorAll('button')].find((item) => item.textContent === 'Compare') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    view.unmount();
    const second = mount({ comparison: null, examples: 2, hasEarlier: false }, async () => ({ ok: true }));
    expect(second.host.textContent).toContain('no earlier version');
    second.unmount();
    expect(calls).toEqual([]);
  });

  it('offers Continue when a comparison was cut off or stopped, and sends the job id to continue it', async () => {
    const calls: unknown[] = [];
    const view = mount({ comparison: job({ state: 'lost', canContinue: true, summary: 'Cut off after 4 runs.' }), examples: 2, hasEarlier: true }, async (request) => { calls.push(request); return { ok: true }; });
    const continueButton = [...view.host.querySelectorAll('button')].find((item) => item.textContent === 'Continue') as HTMLButtonElement;
    expect(continueButton).toBeTruthy();
    await act(async () => { continueButton.click(); await flush(); });
    expect(calls).toEqual([{ do: 'job.continue', tic: 'tic_a', id: 'job_1' }]);
    view.unmount();
  });

  it('says Stopping… only until the job has changed state, then the line goes', async () => {
    const view = mount({ comparison: job(), examples: 2, hasEarlier: true }, async () => ({ ok: true }));
    const stop = [...view.host.querySelectorAll('button')].find((item) => item.textContent === 'Stop comparing') as HTMLButtonElement;
    await act(async () => { stop.click(); await flush(); });
    expect(view.host.textContent).toContain('Stopping…');
    await act(async () => { view.render({ comparison: job({ state: 'stopped', summary: 'Stopped after 4 runs.' }), examples: 2, hasEarlier: true }); await flush(); });
    expect(view.host.textContent).not.toContain('Stopping…');
    expect(view.host.textContent).toContain('Stopped after 4 runs.');
    view.unmount();
  });

  it('a line from a press goes once the job starts, and is not shown while it runs', async () => {
    const view = mount({ comparison: null, examples: 2, hasEarlier: true }, async () => ({ ok: true, text: 'Comparing the earlier version with now.' }));
    const start = [...view.host.querySelectorAll('button')].find((item) => item.textContent === 'Compare') as HTMLButtonElement;
    await act(async () => { start.click(); await flush(); });
    expect(view.host.textContent).toContain('Comparing the earlier version with now.');
    await act(async () => { view.render({ comparison: job(), examples: 2, hasEarlier: true }); await flush(); });
    expect(view.host.textContent).not.toContain('Comparing the earlier version with now.');
    expect(view.host.textContent).toContain('Comparing in Jobs: 4 of 10 runs done.');
    view.unmount();
  });
});

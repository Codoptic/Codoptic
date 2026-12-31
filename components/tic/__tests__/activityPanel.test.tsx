// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { ActivityPanel } from '../ActivityPanel';
import type { LiveTurn } from '../liveTypes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const now = Date.UTC(2026, 11, 28, 10, 0);

describe('the activity panel', () => {
  it('shows the run going on: who started it, each step as running, what waits, and the queue', () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    const live: LiveTurn = {
      turn: 't1', via: 'telegram', text: '', startedAt: now, steps: [{ id: 's1', tool: 'remember', done: false }],
    };
    act(() => root.render(
      <ActivityPanel
        rows={[]}
        now={now}
        live={live}
        queued={[{ id: 'q1', text: 'Later please', at: now, via: 'phone', redirect: true }]}
        approvals={[{ id: 'a1', tool: 'mail_send', target: 'pat@example.com' } as never]}
        recent={[]}
      />,
    ));
    expect(host.textContent).toContain('From Telegram');
    expect(host.textContent).toContain('Remember, in progress');
    expect(host.textContent).toContain('Waiting for your yes');
    expect(host.textContent).toContain('pat@example.com');
    expect(host.textContent).toContain('Next, after the change of direction');
    expect(host.textContent).toContain('Later please');
    act(() => root.unmount());
    host.remove();
  });

  it('renders a queued message as markdown', () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => root.render(
      <ActivityPanel
        rows={[]}
        now={now}
        live={null}
        queued={[{ id: 'q1', text: 'use **blue**', at: now, via: 'phone' }]}
        approvals={[]}
        recent={[]}
      />,
    ));
    expect(host.querySelector('strong')?.textContent).toBe('blue');
    expect(host.textContent).not.toContain('**blue**');
    act(() => root.unmount());
    host.remove();
  });

  it('lists recent runs by step name and outcome only, with no words from the steps', () => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => root.render(
      <ActivityPanel
        rows={[]}
        now={now}
        live={null}
        queued={[]}
        approvals={[]}
        recent={[{ id: 'r1', via: 'routine', startedAt: now - 5000, endedAt: now, outcome: 'redirected', steps: [{ tool: 'remember', status: 'stopped' }] }]}
      />,
    ));
    expect(host.textContent).toContain('From a routine');
    expect(host.textContent).toContain('Changed direction');
    expect(host.textContent).toContain('Remember, stopped');
    act(() => root.unmount());
    host.remove();
  });
});

describe('a helper in the activity panel', () => {
  const render = (rows: unknown[]) => {
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    act(() => root.render(
      <ActivityPanel rows={rows as never} now={now} live={null} queued={[]} approvals={[]} recent={[]} />,
    ));
    return { host, root };
  };

  it('says a helper that never reported back has started, with no recorded end, and does not call it a failure', () => {
    const { host, root } = render([{ at: now - 60_000, tool: 'helper_run', by: 'free', digest: 'd1', ok: false, pending: true }]);
    expect(host.textContent).toContain('Helper run');
    expect(host.textContent).toContain('Started. No end was recorded.');
    expect(host.textContent).not.toContain('Failed');
    act(() => root.unmount());
    host.remove();
  });

  it('does not say a finished helper has no recorded end', () => {
    const { host, root } = render([{ at: now - 60_000, tool: 'helper_run', by: 'free', digest: 'd1', ok: true }]);
    expect(host.textContent).toContain('Helper run');
    expect(host.textContent).not.toContain('No end was recorded');
    act(() => root.unmount());
    host.remove();
  });

  it('shows a helper that failed as Failed, not as having no end', () => {
    const { host, root } = render([{ at: now - 60_000, tool: 'helper_run', by: 'free', digest: 'd1', ok: false }]);
    expect(host.textContent).toContain('Failed');
    expect(host.textContent).not.toContain('No end was recorded');
    act(() => root.unmount());
    host.remove();
  });
});

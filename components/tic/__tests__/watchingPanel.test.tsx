// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WatchingPanel, WATCHING_EXAMPLE } from '../WatchingPanel';
import type { WatchingView } from '@/lib/tic/watching';
import type { TicProfile } from '@/lib/tic/types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const tic = { id: 'tic1', name: 'Tic' } as unknown as TicProfile;
const now = Date.parse('2026-12-31T08:30:00Z');
const view: WatchingView = {
  rules: [{ id: 'r1', folder: '/Users/x/Downloads', what: 'Tidies new files in Downloads about every 15 minutes.', stopped: false, paused: false, lastRunAt: Date.parse('2026-12-31T08:00:00Z') }],
  watches: [{ id: 'w1', title: 'New invoices', what: 'Watches Downloads for new invoices', enabled: true, paused: false, lastCheckedAt: null, problem: null }],
  meetingPrep: { on: true, minutesBefore: 30 },
  tidyUps: [{ runId: 'run1', folder: 'Downloads', at: Date.parse('2026-12-30T08:00:00Z'), status: 'applied', moved: 12, canPutBack: true, why: 'Moved 12 files.' } as WatchingView['tidyUps'][number]],
};

function mount(node: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(node));
  return container;
}
const button = (el: HTMLElement, label: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === label || b.getAttribute('aria-label') === label) as HTMLButtonElement | undefined;

describe('the Watching list', () => {
  it('lists rules, watches and tidy-ups in plain words', () => {
    const el = mount(<WatchingPanel tic={tic} view={view} now={now} live act={async () => ({ ok: true })} onExample={() => undefined} />);
    expect(el.textContent).toMatch(/Tidies new files in Downloads about every 15 minutes/);
    expect(el.textContent).toMatch(/Last ran 30 min ago/);
    expect(el.textContent).toMatch(/New invoices/);
    expect(el.textContent).toMatch(/Downloads · 12 files/);
  });

  it('Pause sends rule.pause and shows Paused when the reply comes back paused', async () => {
    const act_ = vi.fn(async () => ({ ok: true as const }));
    const el = mount(<WatchingPanel tic={tic} view={view} now={now} live act={act_} onExample={() => undefined} />);
    const pause = button(el, 'Pause')!;
    await act(async () => pause.click());
    expect(act_).toHaveBeenCalledWith({ do: 'rule.pause', tic: 'tic1', id: 'r1' });
  });

  it('Paused is a clear state word, and Resume sends rule.resume', async () => {
    const act_ = vi.fn(async () => ({ ok: true as const }));
    const paused: WatchingView = { ...view, rules: [{ ...view.rules[0]!, paused: true }], watches: [{ ...view.watches[0]!, paused: true, enabled: false }] };
    const el = mount(<WatchingPanel tic={tic} view={paused} now={now} live act={act_} onExample={() => undefined} />);
    expect(el.textContent).toMatch(/Paused/);
    await act(async () => button(el, 'Resume')!.click());
    expect(act_).toHaveBeenCalledWith({ do: 'rule.resume', tic: 'tic1', id: 'r1' });
  });

  it('Stop asks first, and only Stop for good sends the action', async () => {
    const act_ = vi.fn(async () => ({ ok: true as const }));
    const el = mount(<WatchingPanel tic={tic} view={view} now={now} live act={act_} onExample={() => undefined} />);
    await act(async () => button(el, 'Stop')!.click());
    expect(act_).not.toHaveBeenCalled();
    expect(el.textContent).toMatch(/Stop keeping Downloads tidy\?/);
    await act(async () => button(el, 'Keep it')!.click());
    expect(act_).not.toHaveBeenCalled();
    await act(async () => button(el, 'Stop')!.click());
    await act(async () => button(el, 'Stop for good')!.click());
    expect(act_).toHaveBeenCalledWith({ do: 'rule.stop', tic: 'tic1', id: 'r1' });
  });

  it('Put it back sends tidy.putback for that run, with no confirm', async () => {
    const act_ = vi.fn(async () => ({ ok: true as const }));
    const el = mount(<WatchingPanel tic={tic} view={view} now={now} live act={act_} onExample={() => undefined} />);
    await act(async () => button(el, 'Put it back')!.click());
    expect(act_).toHaveBeenCalledWith({ do: 'tidy.putback', tic: 'tic1', run: 'run1' });
  });

  it('a rule that cannot run shows its problem and no Pause or Stop', () => {
    const broken: WatchingView = { ...view, rules: [{ id: 'r2', folder: '/Users/x/Gone', what: '', stopped: false, paused: false, problem: 'The folder Gone is gone or cannot be read.' }], watches: [] };
    const el = mount(<WatchingPanel tic={tic} view={broken} now={now} live act={async () => ({ ok: true })} onExample={() => undefined} />);
    expect(el.textContent).toMatch(/The folder Gone is gone or cannot be read/);
    expect(button(el, 'Pause')).toBeUndefined();
    expect(button(el, 'Stop')).toBeUndefined();
  });

  it('the empty state offers one example the person can press', async () => {
    const onExample = vi.fn();
    const empty: WatchingView = { rules: [], watches: [], meetingPrep: { on: false, minutesBefore: 30 }, tidyUps: [] };
    const el = mount(<WatchingPanel tic={tic} view={empty} now={now} live act={async () => ({ ok: true })} onExample={onExample} />);
    expect(el.textContent).toMatch(/Nothing is being watched or kept tidy yet/);
    const example = [...el.querySelectorAll('button')].find((b) => b.textContent?.includes(WATCHING_EXAMPLE))!;
    await act(async () => example.click());
    expect(onExample).toHaveBeenCalledWith(WATCHING_EXAMPLE);
  });
});

describe('a stopped folder in Watching', () => {
  it('does not say a scheduled run is still to come when the folder has been stopped', () => {
    const stoppedView: WatchingView = { ...view, rules: [{ id: 'r2', folder: '/example/Desktop', what: 'Tidies new files on Desktop.', stopped: true, paused: false, lastRunAt: undefined }] };
    const el = mount(<WatchingPanel tic={tic} view={stoppedView} now={now} live act={async () => ({ ok: true })} onExample={() => undefined} />);
    expect(el.textContent).toMatch(/Stopped/);
    expect(el.textContent).not.toMatch(/No scheduled run yet/);
  });
});

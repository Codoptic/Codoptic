// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TicJobView } from '@/lib/tic/jobs';
import { JobStrip, jobStatus } from '../JobStrip';
import { ThreadItems } from '../Thread';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let container: HTMLDivElement;
let root: Root;
beforeEach(() => { container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container); });
afterEach(() => { act(() => root.unmount()); container.remove(); });

const job = (over: Partial<TicJobView> = {}): TicJobView => ({ id: 'j1', name: 'Ledgers', kind: 'goal', state: 'running', progress: '90 of 120 ledgers written.', startedAt: 1, updatedAt: 1, trail: [], canContinue: false, ...over } as TicJobView);
const draw = (node: React.ReactNode) => act(async () => { root.render(node); });

describe('the line over the message box while a job runs', () => {
  it('says how far it has got, opens the steps, and stops it', async () => {
    const onOpen = vi.fn(); const onStop = vi.fn();
    await draw(<JobStrip jobs={[job()]} live onOpen={onOpen} onStop={onStop} />);
    expect(container.textContent).toContain('90 of 120 ledgers written.');
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label^="Working on your goal"]')!.click(); });
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="Stop: Ledgers"]')!.click(); });
    expect(onOpen).toHaveBeenCalledOnce();
    expect(onStop).toHaveBeenCalledWith('j1');
  });

  it('counts several jobs, and shows nothing when none runs', async () => {
    expect(jobStatus([job(), job({ id: 'j2' })])).toBe('2 jobs running');
    await draw(<JobStrip jobs={[job({ state: 'done' }), job({ id: 'j2', state: 'waiting' })]} live onOpen={() => undefined} onStop={() => undefined} />);
    expect(container.textContent).toBe('');
  });

  it('puts the marks on the end of a goal, not on every step to it', async () => {
    const entry = (id: string, text: string) => ({ id, at: 1, role: 'tic' as const, via: 'goal' as const, text });
    await draw(<ol><ThreadItems entries={[entry('a', 'Step one'), entry('b', 'All done')]} now={2} name="Tic" onRate={() => undefined} /></ol>);
    expect(container.querySelectorAll('button[aria-label="Good reply"]')).toHaveLength(1);
    expect(container.querySelectorAll('li')[1]!.querySelector('button[aria-label="Good reply"]')).not.toBeNull();
  });
});

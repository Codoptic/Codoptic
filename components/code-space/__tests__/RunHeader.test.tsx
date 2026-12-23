import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyRunInfo, type RunInfo } from '@/lib/code-space/runInfo';
import { RunHeader } from '../RunHeader';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

const info: RunInfo = {
  ...emptyRunInfo(0, 'r1'), endedAt: 2_460_000, provider: 'freerouter', model: 'nvidia/nvidia/super-vl', inputTokens: 200_000, outputTokens: 12_000, turns: 9,
  stretches: [{ lane: 'plan', start: 0, end: 60_000 }, { lane: 'test', start: 60_000, end: 2_460_000 }],
  marks: [{ kind: 'failed', at: 90_000, lane: 'test', text: 'npm test failed' }],
  problems: [{ at: 30_000, provider: 'freerouter', model: 'a/ultra', outcome: 'failed', ms: 4_000, status: 429, reason: 'quota' }],
  goal: { condition: 'All tests pass', status: 'active', maxMs: 8 * 3_600_000, usedMs: 0, checkCount: 1, lastCheck: { at: 1, met: false, reason: 'two tests fail' } },
};

describe('RunHeader', () => {
  it('shows time, tokens, model and goal, and describes the line in words', () => {
    act(() => root.render(<RunHeader info={info} running={false} onStop={() => undefined} />));
    expect(host.textContent).toContain('41 min · 212k tokens · super-vl');
    expect(host.textContent).toContain('All tests pass');
    expect(host.textContent).toContain('Still missing: two tests fail');
    expect(host.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('Planning 1 min, editing 0 s, testing 40 min, 1 failed check.');
    expect(host.textContent).not.toContain('Stop run');
  });

  it('opens the log, newest first, and stops the run', () => {
    const onStop = vi.fn();
    act(() => root.render(<RunHeader info={info} running onStop={onStop} />));
    const button = (name: string) => [...host.querySelectorAll('button')].find((item) => item.textContent!.includes(name))!;
    act(() => button('Run log').click());
    expect([...host.querySelectorAll('li')].map((item) => item.textContent)).toEqual(['1 minnpm test failed', '30 sultra on freerouter failed after 4 s (HTTP 429): quota']);
    act(() => button('Stop run').click());
    expect(onStop).toHaveBeenCalledOnce();
  });
});

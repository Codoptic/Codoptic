import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useFadingNotice } from './useFadingNotice';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.useFakeTimers();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function Probe({ notice, clear }: { notice: string | null; clear: () => void }) {
  useFadingNotice(notice, clear, 4000);
  return null;
}

describe('useFadingNotice', () => {
  it('clears a notice by itself after a few seconds', () => {
    const clear = vi.fn();
    act(() => root.render(<Probe notice="Nothing to take back." clear={clear} />));
    act(() => vi.advanceTimersByTime(3900));
    expect(clear).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(200));
    expect(clear).toHaveBeenCalledTimes(1);
  });

  it('does nothing when there is no notice', () => {
    const clear = vi.fn();
    act(() => root.render(<Probe notice={null} clear={clear} />));
    act(() => vi.advanceTimersByTime(10_000));
    expect(clear).not.toHaveBeenCalled();
  });

  it('restarts the wait when a new notice comes, so the newest stays for its full time', () => {
    const clear = vi.fn();
    act(() => root.render(<Probe notice="First" clear={clear} />));
    act(() => vi.advanceTimersByTime(3000));
    act(() => root.render(<Probe notice="Second" clear={() => clear()} />));
    act(() => vi.advanceTimersByTime(3000));
    expect(clear).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1100));
    expect(clear).toHaveBeenCalledTimes(1);
  });
});

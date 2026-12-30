import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Design, DesignOp } from '@/lib/codesign/types';
import { applyOps } from '@/lib/codesign/ops';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import { FindPanel } from './FindPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function type(el: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

function mount(design: Design, apply = vi.fn(), select = vi.fn()) {
  act(() => root.render(<FindPanel design={design} select={select} apply={apply} />));
  return { apply, select };
}

describe('FindPanel', () => {
  it('says to type something, then says how many matches', () => {
    const d = buildSample(SAMPLES[1]!).design;
    mount(d);
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Type what to find.');
    act(() => type(host.querySelector<HTMLInputElement>('#find-query')!, 'zzz-not-here'));
    expect(host.querySelector('[role="status"]')?.textContent).toBe('No matches for “zzz-not-here”.');
  });

  it('lists matches, and replaces the chosen ones in one change with a plain label', () => {
    const d = buildSample(SAMPLES[1]!).design;
    const { apply } = mount(d);
    act(() => type(host.querySelector<HTMLInputElement>('#find-query')!, 'bakery'));
    act(() => type(host.querySelector<HTMLInputElement>('#find-replacement')!, 'bakehouse'));
    const items = host.querySelectorAll('ul[aria-label="Matches"] li');
    expect(items.length).toBeGreaterThan(0);
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Replace in'))!;
    act(() => button.click());
    expect(apply).toHaveBeenCalledTimes(1);
    const [ops, label] = apply.mock.calls[0] as unknown as [DesignOp[], string];
    expect(label).toMatch(/^Replaced “bakery” with “bakehouse” in \d+ places?$/);
    expect(applyOps(d, ops).ok).toBe(true);
  });

  it('leaves a match out when it is unticked', () => {
    const d = buildSample(SAMPLES[1]!).design;
    const { apply } = mount(d);
    act(() => type(host.querySelector<HTMLInputElement>('#find-query')!, 'bakery'));
    act(() => type(host.querySelector<HTMLInputElement>('#find-replacement')!, 'bakehouse'));
    const boxes = [...host.querySelectorAll<HTMLInputElement>('ul[aria-label="Matches"] input[type="checkbox"]')];
    act(() => boxes[0]!.click());
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Replace in'))!;
    act(() => button.click());
    const [, label] = apply.mock.calls[0] as unknown as [DesignOp[], string];
    expect(label).toContain(`in ${boxes.length - 1} place`);
  });

  it('shows the found word marked, with no replacement and no struck-out text, until something is typed', () => {
    const d = buildSample(SAMPLES[1]!).design;
    mount(d);
    act(() => type(host.querySelector<HTMLInputElement>('#find-query')!, 'bakery'));
    expect(host.querySelector('ul[aria-label="Matches"] mark')?.textContent?.toLowerCase()).toBe('bakery');
    expect(host.querySelector('.line-through')).toBeNull();
    expect([...host.querySelectorAll('button')].some((b) => b.textContent?.startsWith('Replace in'))).toBe(false);
  });

  it('removes the found words only from a separate action with a clear name', () => {
    const d = buildSample(SAMPLES[1]!).design;
    const { apply } = mount(d);
    act(() => type(host.querySelector<HTMLInputElement>('#find-query')!, 'bakery'));
    const remove = [...host.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Remove from'))!;
    expect(remove).toBeDefined();
    act(() => remove.click());
    expect(apply).toHaveBeenCalledTimes(1);
    const [, label] = apply.mock.calls[0] as unknown as [DesignOp[], string];
    expect(label).toMatch(/^Removed “bakery” from \d+ places?$/);
  });
});

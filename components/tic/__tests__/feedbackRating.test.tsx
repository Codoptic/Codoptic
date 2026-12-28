// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Rating } from '../Rating';
import { FEEDBACK_REASON_MAX } from '@/lib/tic/types';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

const control = (label: string) => container.querySelector(`button[aria-label="${label}"]`) as HTMLButtonElement;
const button = (label: string) => Array.from(container.querySelectorAll('button')).find((item) => item.textContent?.trim() === label) as HTMLButtonElement | undefined;

describe('good and bad marks on a Tic reply', () => {
  it('has two 44px icon buttons, good and bad, with words beside a mark', async () => {
    const onRate = vi.fn();
    await act(async () => { root.render(<Rating onRate={onRate} />); });
    expect(control('Good reply').className).toContain('!h-11');
    expect(control('Bad reply').className).toContain('!w-11');
    await act(async () => { control('Good reply').click(); });
    expect(onRate).toHaveBeenLastCalledWith('good');
  });

  it('a second tap on a pressed good mark clears it', async () => {
    const onRate = vi.fn();
    await act(async () => { root.render(<Rating feedback={{ rating: 'good', at: 1 }} onRate={onRate} />); });
    expect(control('Good reply').getAttribute('aria-pressed')).toBe('true');
    expect(container.textContent).toContain('Marked good');
    await act(async () => { control('Good reply').click(); });
    expect(onRate).toHaveBeenLastCalledWith(null);
  });

  it('a bad mark is saved at once, then offers an optional reason that can be skipped', async () => {
    const onRate = vi.fn();
    await act(async () => { root.render(<Rating onRate={onRate} />); });
    await act(async () => { control('Bad reply').click(); });
    expect(onRate).toHaveBeenCalledWith('bad');
    expect(container.querySelector('textarea')).toBeTruthy();
    expect(container.textContent).toContain('Optional');
    await act(async () => { button('Skip')!.click(); });
    expect(container.querySelector('textarea')).toBeNull();
    expect(onRate).toHaveBeenCalledTimes(1);
  });

  it('sends the typed reason, bounded to the reason limit', async () => {
    const onRate = vi.fn();
    await act(async () => { root.render(<Rating onRate={onRate} />); });
    await act(async () => { control('Bad reply').click(); });
    const area = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(area.maxLength).toBe(FEEDBACK_REASON_MAX);
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(area, '  Too long, please.  ');
      area.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => {
      container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(onRate).toHaveBeenLastCalledWith('bad', 'Too long, please.');
  });

  it('shows a saved reason, and lets the person change it', async () => {
    const onRate = vi.fn();
    await act(async () => { root.render(<Rating feedback={{ rating: 'bad', reason: 'Use my first name.', at: 1 }} onRate={onRate} />); });
    expect(container.textContent).toContain('Use my first name.');
    await act(async () => { control('Change reason')!.click(); });
    expect((container.querySelector('textarea') as HTMLTextAreaElement).value).toBe('Use my first name.');
  });
});

// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReplyRating } from '../ReplyRating';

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
const keep = () => Array.from(container.querySelectorAll('button')).find((button) => button.textContent?.trim() === 'Keep this for the project');

describe('good and bad marks on a finished reply', () => {
  it('marks good, and a second tap clears it', async () => {
    const onRate = vi.fn();
    await act(async () => { root.render(<ReplyRating onRate={onRate} />); });
    await act(async () => { control('Good reply').click(); });
    expect(onRate).toHaveBeenLastCalledWith('good');
    await act(async () => { root.render(<ReplyRating mark={{ rating: 'good', at: 1 }} onRate={onRate} />); });
    await act(async () => { control('Good reply').click(); });
    expect(onRate).toHaveBeenLastCalledWith(null);
  });

  it('asks for a reason after a bad mark, and saves it with the mark', async () => {
    const onRate = vi.fn();
    await act(async () => { root.render(<ReplyRating onRate={onRate} />); });
    await act(async () => { control('Bad reply').click(); });
    expect(onRate).toHaveBeenLastCalledWith('bad');
    const textarea = container.querySelector('textarea') as HTMLTextAreaElement;
    expect(textarea).toBeTruthy();
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
      setter.call(textarea, 'It skipped the tests');
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    expect(onRate).toHaveBeenLastCalledWith('bad', 'It skipped the tests');
  });

  it('offers to keep a bad reason for the project, and does not keep it on its own', async () => {
    const onKeep = vi.fn(async () => 'Sent to Learning. Nothing is kept until you approve it there.');
    await act(async () => { root.render(<ReplyRating mark={{ rating: 'bad', reason: 'It skipped the tests', at: 1 }} onRate={vi.fn()} onKeep={onKeep} />); });
    expect(onKeep).not.toHaveBeenCalled();
    await act(async () => { keep()!.click(); });
    expect(onKeep).toHaveBeenCalledWith('It skipped the tests');
    expect(container.textContent).toContain('Nothing is kept until you approve it there.');
  });

  it('offers nothing to keep when a bad mark has no reason', async () => {
    await act(async () => { root.render(<ReplyRating mark={{ rating: 'bad', at: 1 }} onRate={vi.fn()} onKeep={vi.fn(async () => 'x')} />); });
    expect(keep()).toBeUndefined();
  });
});

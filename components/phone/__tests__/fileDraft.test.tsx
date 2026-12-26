import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileTray } from '../FileDraft';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
});
afterEach(() => host.remove());

describe('the files chosen for a message', () => {
  it('lists each file with its size and lets one be taken off', async () => {
    const onRemove = vi.fn();
    const root = createRoot(host);
    await act(async () => root.render(<FileTray items={[{ id: 'a', name: 'notes.md', size: 2048, data: 'x' }]} error={null} busy={false} onRemove={onRemove} />));
    expect(host.textContent).toContain('notes.md');
    expect(host.textContent).toContain('2 KB');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Remove notes.md"]')!.click());
    expect(onRemove).toHaveBeenCalledWith('a');
    await act(async () => root.unmount());
  });

  it('says in plain words why a file was not attached', async () => {
    const root = createRoot(host);
    await act(async () => root.render(<FileTray items={[]} error="big.txt is over 10 MB, so it is not attached." busy={false} onRemove={vi.fn()} />));
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('big.txt is over 10 MB, so it is not attached.');
    await act(async () => root.unmount());
  });
});

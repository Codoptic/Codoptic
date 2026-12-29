// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { History } from '../History';
import type { ChoiceEntry } from '../liveTypes';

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

const conversations = [{ id: 'c1', title: 'Trip to Perth', updatedAt: Date.now(), count: 2 }] as unknown as Parameters<typeof History>[0]['conversations'];

describe('History: a conversation that cannot be opened', () => {
  it('says it could not be opened, not that it is empty, and offers Try again', async () => {
    const load = vi.fn<(id: string) => Promise<ChoiceEntry[] | null>>().mockResolvedValueOnce(null).mockResolvedValueOnce([]);
    await act(async () => { root.render(<History name="Tic" conversations={conversations} load={load} onClose={vi.fn()} />); });
    await act(async () => { Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Trip to Perth'))?.click(); });
    expect(container.textContent).toContain('Could not open that conversation. Check the connection, then try again.');
    expect(container.textContent).not.toContain('Nothing is left in this conversation.');
    const retry = container.querySelector('button[aria-label="Try again"]') as HTMLButtonElement;
    await act(async () => { retry.click(); });
    expect(load).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Nothing is left in this conversation.');
  });
});

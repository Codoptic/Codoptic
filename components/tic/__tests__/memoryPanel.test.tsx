// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { MemoryPanel } from '../MemoryPanel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('MemoryPanel', () => {
  it('renders a memory as markdown', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <MemoryPanel
          tic={{ id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 }}
          memory={[{ id: 'm1', text: 'I like the **7 am** train.', at: 1, origin: 'you' }]}
          live
          act={async () => ({ ok: true })}
          onExport={() => undefined}
        />,
      );
    });
    expect(container.querySelector('strong')?.textContent).toBe('7 am');
    expect(container.textContent).not.toContain('**7 am**');
  });

  it('shows a replaced fact as history, with the newer fact it gave way to, and no Change or Keep', async () => {
    const sent: unknown[] = [];
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <MemoryPanel
          tic={{ id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 }}
          memory={[
            { id: 'm1', text: 'The dentist is on Tuesday', at: 1, origin: 'tic', replacedBy: 'm2' },
            { id: 'm2', text: 'The dentist is on Thursday', at: 2, origin: 'tic' },
          ]}
          live
          act={async (action) => { sent.push(action); return { ok: true }; }}
          onExport={() => undefined}
        />,
      );
    });
    const rows = container.querySelectorAll('li');
    expect(rows[0]!.textContent).toContain('Replaced · not used');
    expect(rows[0]!.textContent).toContain('Now: “The dentist is on Thursday”');
    expect(rows[0]!.querySelector('[aria-label="Change: The dentist is on Tuesday"]')).toBeNull();
    expect(rows[0]!.querySelector('[aria-label="Keep: The dentist is on Tuesday"]')).toBeNull();
    expect(rows[0]!.querySelector('[aria-label="Forget: The dentist is on Tuesday"]')).not.toBeNull();
    expect(rows[1]!.textContent).not.toContain('Replaced');
    await act(async () => { rows[0]!.querySelector<HTMLButtonElement>('[aria-label="Use again: The dentist is on Tuesday"]')!.click(); });
    expect(sent).toEqual([{ do: 'memory.restore', tic: 'tic_1', id: 'm1' }]);
  });
});

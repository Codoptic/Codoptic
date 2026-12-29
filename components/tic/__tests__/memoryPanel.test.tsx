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
});

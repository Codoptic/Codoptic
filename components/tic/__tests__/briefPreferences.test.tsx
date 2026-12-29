// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { RoutinesPanel } from '../RoutinesPanel';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('morning brief preferences', () => {
  it('renders a thumbs-down reason as markdown', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <RoutinesPanel
          tic={{ id: 'tic_1', name: 'Tic', colour: 'blue', about: '', createdAt: 1 }}
          routines={[]}
          history={[]}
          live
          act={async () => ({ ok: true })}
          briefPreferences={[{ id: 'p1', entry: 'e1', text: 'Skip the **LinkedIn** notes.', at: 1 }]}
        />,
      );
    });
    expect(container.querySelector('strong')?.textContent).toBe('LinkedIn');
    expect(container.textContent).not.toContain('**LinkedIn**');
  });
});

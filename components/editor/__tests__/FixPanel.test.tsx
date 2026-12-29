import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FixPanel } from '../FixPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })));
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  window.localStorage.removeItem('codoptic:fix-panel:v1');
  vi.unstubAllGlobals();
});

describe('FixPanel', () => {
  it('keeps Change it and Ask me first as words', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(<FixPanel onFixApplied={() => undefined} />));
    expect(container.textContent).toContain('Change it');
    expect(container.textContent).toContain('Ask me first');
  });

  it('puts Another change on an icon after a change is done', async () => {
    window.localStorage.setItem('codoptic:fix-panel:v1', JSON.stringify({ changeDescription: 'add a cache', step: 'complete', clarify: null, answers: {} }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<FixPanel onFixApplied={() => undefined} />);
    });
    const again = Array.from(container.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Another change' || button.textContent?.trim() === 'Another change');
    expect(again).toBeTruthy();
    expect(again?.getAttribute('aria-label')).toBe('Another change');
    expect(again?.textContent?.trim()).toBe('');
  });

  it('renders clarifying questions as markdown', async () => {
    window.localStorage.setItem('codoptic:fix-panel:v1', JSON.stringify({
      changeDescription: 'add a cache',
      step: 'questions',
      clarify: {
        intent_summary: 'Cache the **login** check.',
        questions: [{
          id: 'q1',
          question: 'Which `session` store?',
          rationale: 'The **store** changes the diagram.',
          options: [{ label: 'In **memory**', description: 'Keep it in `process`' }],
          allow_multiple: false,
        }],
      },
      answers: {},
    }));
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<FixPanel onFixApplied={() => undefined} />);
    });
    expect([...container.querySelectorAll('strong')].map((node) => node.textContent)).toEqual(['login', 'store', 'memory']);
    expect([...container.querySelectorAll('code')].map((node) => node.textContent)).toEqual(['session', 'process']);
    expect(container.textContent).not.toContain('**login**');
    expect(container.textContent).not.toContain('**memory**');
  });
});

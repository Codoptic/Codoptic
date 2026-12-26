import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { TrustLine } from '../TrustLine';
import type { DiagramSource } from '@/lib/state/projectStorage';

let root: Root | null = null;
let container: HTMLDivElement | null = null;

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function render(ui: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(ui));
  return container;
}

const source: DiagramSource = {
  root: '/repo',
  commit: 'abcdef1234567',
  trust: { filesRead: ['lib/a.ts', 'lib/b.ts'], filesReadCount: 2, summary: 'Mapped the store.' },
};

describe('TrustLine', () => {
  it('says Not checked, never Checked, when the check did not run', () => {
    const el = render(<TrustLine source={source} boxes={3} links={2} evidence={null} />);
    expect(el.textContent).toContain('Not checked');
    expect(el.textContent).not.toContain('Checked');
    expect(el.textContent).not.toContain('Matches');
    act(() => (el.querySelector('button[aria-expanded]') as HTMLButtonElement).click());
    expect(el.textContent).toContain('3 boxes, 2 links.');
    expect(el.textContent).toContain('Drawn at commit abcdef1');
  });

  it('says how many boxes no longer match when any moved', () => {
    const evidence = {
      A: { state: 'linked' as const, text: 'Linked to its source' },
      B: { state: 'moved' as const, text: 'Moved: the code moved or its line changed' },
    };
    const el = render(<TrustLine source={source} boxes={2} links={1} evidence={evidence} />);
    expect(el.textContent).toContain('1 of 2 boxes no longer match the code');
  });

  it('opens to show the summary and the files read, with the full count', () => {
    const evidence = { A: { state: 'linked' as const, text: 'Linked to its source' } };
    const el = render(<TrustLine source={source} boxes={1} links={0} evidence={evidence} />);
    expect(el.textContent).toContain('Matches the code');
    expect(el.textContent).not.toContain('Mapped the store.');
    const toggle = el.querySelector('button[aria-expanded]') as HTMLButtonElement;
    act(() => toggle.click());
    expect(el.textContent).toContain('Mapped the store.');
    expect(el.textContent).toContain('Read 2 files');
    expect(el.textContent).toContain('lib/a.ts');
  });
});

// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';
import { MissionSections } from '../MissionSections';
import type { MissionView } from '@/lib/code-space/runtime/goalStore';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

const mission: MissionView = {
  file: '.codoptic/missions/login.md',
  doneWhen: [{ text: 'The **login** check still works.', state: 'open' }],
  checks: [],
  items: [{ text: 'Found a `session` store.', state: 'open', why: 'It is **shared**.' }],
  outOfScope: ['The **website**.'],
  rounds: [],
  roundCount: 0,
};

describe('MissionSections', () => {
  it('renders mission points, findings and out-of-scope lines as markdown', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<MissionSections mission={mission} />);
    });
    expect([...container.querySelectorAll('strong')].map((node) => node.textContent)).toEqual(['login', 'shared', 'website']);
    expect(container.querySelector('code')?.textContent).toBe('session');
    expect(container.textContent).not.toContain('**login**');
  });

  it('renders a round note as markdown', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root!.render(<MissionSections mission={{
        ...mission,
        rounds: [{ n: 1, at: 1, ms: 1000, shown: 1, of: 2, failed: [], files: 1, note: 'Kept the **login** check.' }],
        roundCount: 1,
      }} />);
    });
    await act(async () => {
      container!.querySelector('button')!.click();
    });
    expect([...container.querySelectorAll('strong')].map((node) => node.textContent)).toContain('login');
    expect(container.textContent).not.toContain('**login** check');
  });
});

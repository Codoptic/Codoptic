// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, expect, it } from 'vitest';
import type { ImplementationContract } from '@/lib/code-space/core';
import { RequirementChecklist } from '../RequirementChecklist';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

it('opens a conversation saved before requirements had a state', () => {
  const contract = { requirements: [{ id: 'r1', text: 'Old requirement' }] } as unknown as ImplementationContract;
  expect(renderToStaticMarkup(<RequirementChecklist contract={contract} />)).toBe('');
});

it('renders a requirement as markdown', async () => {
  const contract = { requirements: [{ id: 'r1', text: 'Keep the **login** check.', status: 'open', reason: 'The `session` store changed.' }] } as unknown as ImplementationContract;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root!.render(<RequirementChecklist contract={contract} />);
  });
  await act(async () => {
    container!.querySelector('button')!.click();
  });
  expect(container.querySelector('strong')?.textContent).toBe('login');
  expect(container.querySelector('code')?.textContent).toBe('session');
  expect(container.textContent).not.toContain('**login**');
});

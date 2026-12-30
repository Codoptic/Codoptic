import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SaveWorkflowPreview } from '../SaveWorkflowPreview';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  vi.unstubAllGlobals();
});

const preview = {
  ok: true,
  suggestedName: 'run-abc123',
  steps: [
    { id: 'explorer', does: 'Find the tokens.', mode: 'read', files: [] },
    { id: 'implementer', does: 'Add the check.', mode: 'write', files: ['auth.ts'] },
  ],
};

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('SaveWorkflowPreview', () => {
  it('shows the steps in plain words, moves one, and saves in the order chosen', async () => {
    const posts: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(init.body ?? '{}'));
        return new Response(JSON.stringify({ ok: true, name: 'expiry', message: 'Saved /expiry. Type /expiry to run it.' }), { status: 200 });
      }
      return new Response(JSON.stringify(preview), { status: 200 });
    }));
    await act(async () => {
      root!.render(<SaveWorkflowPreview projectRoot="/tmp/p" runId="run-1" />);
    });
    await flush();
    expect(container!.textContent).toContain('Changes files: auth.ts');
    expect(container!.textContent).toContain('Reads only');
    const down = container!.querySelector<HTMLButtonElement>('button[aria-label="Move step 1 down"]')!;
    act(() => down.click());
    const name = container!.querySelector<HTMLInputElement>('input[id^="wf-name-"]')!;
    act(() => {
      // React tracks the value itself, so it is set through the native setter before the input event.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'expiry');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const save = [...container!.querySelectorAll('button')].find((b) => b.textContent === 'Save')!;
    await act(async () => save.click());
    await flush();
    expect(posts[0]).toMatchObject({ name: 'expiry', steps: [{ id: 'implementer' }, { id: 'explorer' }] });
    expect(container!.querySelector('[role="status"]')?.textContent).toContain('Type /expiry to run it.');
  });
});

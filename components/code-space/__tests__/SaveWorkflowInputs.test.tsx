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
  steps: [{ id: 'change', does: 'Add the expiry check to src/auth.ts.', mode: 'write', files: ['src/auth.ts'] }],
  inputs: [{ name: 'auth', example: 'src/auth.ts' }],
};

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function typeInto(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('SaveWorkflowPreview: file names as inputs', () => {
  it('shows each file as an input with a plain name and its example, and saves them as the person left them', async () => {
    const posts: Array<{ inputs?: unknown }> = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: { method?: string; body?: string }) => {
      if (init?.method === 'POST') {
        posts.push(JSON.parse(init.body ?? '{}'));
        return new Response(JSON.stringify({ ok: true, name: 'expiry', message: 'Saved /expiry.' }), { status: 200 });
      }
      return new Response(JSON.stringify(preview), { status: 200 });
    }));
    await act(async () => {
      root!.render(<SaveWorkflowPreview projectRoot="/tmp/p" runId="run-1" />);
    });
    await flush();
    expect(container!.textContent).toContain('Inputs: each runs with the file given after its name');
    const inputName = container!.querySelector<HTMLInputElement>('input[aria-label="Input name for src/auth.ts"]')!;
    expect(inputName.value).toBe('auth');
    typeInto(inputName, 'login_file');
    const example = container!.querySelector<HTMLInputElement>('input[aria-label="Example file for login_file"]')!;
    expect(example.value).toBe('src/auth.ts');
    const name = container!.querySelector<HTMLInputElement>('input[id^="wf-name-"]')!;
    typeInto(name, 'expiry');
    const save = [...container!.querySelectorAll('button')].find((b) => b.textContent === 'Save')!;
    await act(async () => save.click());
    await flush();
    expect(posts[0]).toMatchObject({ name: 'expiry', inputs: [{ name: 'login_file', example: 'src/auth.ts' }] });
  });
});

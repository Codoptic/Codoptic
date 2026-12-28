// @vitest-environment happy-dom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NewChatDialog } from '../NewChatDialog';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let onStart: ReturnType<typeof vi.fn<(privateChat: boolean) => void>>;

async function render() {
  await act(async () => {
    root.render(<NewChatDialog busy={false} onStart={onStart} onClose={() => undefined} />);
  });
}

const buttonNamed = (label: string) => [...document.querySelectorAll('button')].find((item) => item.textContent?.trim() === label);

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  onStart = vi.fn<(privateChat: boolean) => void>();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

describe('starting a new chat', () => {
  it('says plainly what a private chat does and does not do', async () => {
    await render();
    const text = document.body.textContent ?? '';
    expect(text).toContain('Tic will not learn from this chat or save memories from it.');
    expect(text).toContain('left out of History and search');
    expect(text).toContain('removed from this Mac when your next chat starts');
    expect(text).toContain('is listed in Activity');
  });

  it('starts an ordinary chat when the switch is left off', async () => {
    await render();
    await act(async () => { buttonNamed('Start chat')!.click(); });
    expect(onStart).toHaveBeenCalledWith(false);
  });

  it('starts a private chat when the switch is on', async () => {
    await render();
    const toggle = document.querySelector<HTMLInputElement>('input[role="switch"]')!;
    await act(async () => { toggle.click(); });
    await act(async () => { buttonNamed('Start chat')!.click(); });
    expect(onStart).toHaveBeenCalledWith(true);
  });
});

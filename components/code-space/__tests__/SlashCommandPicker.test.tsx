import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SlashCommandPicker } from '../SlashCommandPicker';
import type { SlashCommand } from '@/lib/code-space/client/commandRequests';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const COMMANDS: SlashCommand[] = [
  { name: 'review', description: 'Review the current diff', origin: 'project' },
  { name: 'refactor', description: 'Refactor a file', origin: 'user', argumentHint: '<file>' },
  { name: 'deploy', description: 'Ship it', origin: 'user' },
];

async function renderPicker(props: Partial<React.ComponentProps<typeof SlashCommandPicker>> = {}) {
  const onPick = vi.fn();
  const onDismiss = vi.fn();
  // The keys belong to the picker while the message box has focus, so the test puts focus in one.
  document.querySelectorAll('[data-agent-composer]').forEach((node) => node.remove());
  const composer = document.createElement('form');
  composer.setAttribute('data-agent-composer', '');
  const box = document.createElement('div');
  box.tabIndex = 0;
  composer.appendChild(box);
  document.body.appendChild(composer);
  box.focus();
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(<SlashCommandPicker commands={COMMANDS} query="re" onPick={onPick} onDismiss={onDismiss} {...props} />);
  });
  return { rendered: container, onPick, onDismiss };
}

function options(): HTMLElement[] {
  return Array.from(container?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
}

function press(key: string) {
  act(() => {
    document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
}

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

describe('SlashCommandPicker', () => {
  it('takes no keys while focus is outside the message box', async () => {
    const { onPick } = await renderPicker();
    document.querySelector<HTMLElement>('[data-agent-composer] div')!.blur();
    document.body.focus();
    press('Enter');
    expect(onPick).not.toHaveBeenCalled();
  });

  it('renders a listbox of matching options with their names and descriptions', async () => {
    const { rendered } = await renderPicker();

    expect(rendered.querySelector('[role="listbox"]')).not.toBeNull();
    expect(options().map((option) => option.textContent)).toEqual([
      expect.stringContaining('/review'),
      expect.stringContaining('/refactor'),
    ]);
    expect(rendered.textContent).toContain('Review the current diff');
    expect(rendered.textContent).toContain('<file>');
    expect(rendered.textContent).not.toContain('/deploy');
  });

  it('highlights the first option and moves the highlight with the arrow keys', async () => {
    await renderPicker();
    const selected = () => options().map((option) => option.getAttribute('aria-selected'));

    expect(selected()).toEqual(['true', 'false']);

    press('ArrowDown');
    expect(selected()).toEqual(['false', 'true']);

    press('ArrowDown');
    expect(selected()).toEqual(['true', 'false']);

    press('ArrowUp');
    expect(selected()).toEqual(['false', 'true']);
  });

  it('picks the highlighted command on Enter', async () => {
    const { onPick } = await renderPicker();

    press('ArrowDown');
    press('Enter');

    expect(onPick).toHaveBeenCalledWith('refactor');
  });

  it('picks the highlighted command on Tab', async () => {
    const { onPick } = await renderPicker();

    press('Tab');

    expect(onPick).toHaveBeenCalledWith('review');
  });

  it('dismisses on Escape without picking', async () => {
    const { onPick, onDismiss } = await renderPicker();

    press('Escape');

    expect(onDismiss).toHaveBeenCalledTimes(1);
    expect(onPick).not.toHaveBeenCalled();
  });

  it('picks a command when its option is clicked', async () => {
    const { onPick } = await renderPicker();

    await act(async () => {
      options()[1]?.click();
    });

    expect(onPick).toHaveBeenCalledWith('refactor');
  });

  it('shows the empty state and lets Enter fall through to the composer when nothing matches', async () => {
    const { rendered, onPick } = await renderPicker({ query: 'zzz' });
    const passThrough = vi.fn();
    document.addEventListener('keydown', passThrough);

    press('Enter');

    expect(rendered.textContent).toContain('No matching commands');
    expect(options()).toHaveLength(0);
    expect(onPick).not.toHaveBeenCalled();
    expect(passThrough).toHaveBeenCalledTimes(1);
    document.removeEventListener('keydown', passThrough);
  });

  it('explains an empty list instead of showing nothing', async () => {
    const { rendered } = await renderPicker({ commands: [], query: '' });
    expect(rendered.textContent).toMatch(/No custom commands for this project/);
    expect(rendered.textContent).toMatch(/\.codoptic\/commands/);
    expect(rendered.textContent).toMatch(/trust/i);
    expect(options()).toHaveLength(0);
  });

  it('keeps "No matching commands" for a project that has commands but none match', async () => {
    const { rendered } = await renderPicker({ query: 'zzz' });
    expect(rendered.textContent).toMatch(/No matching commands/);
    expect(rendered.textContent).not.toMatch(/No custom commands/);
  });
});

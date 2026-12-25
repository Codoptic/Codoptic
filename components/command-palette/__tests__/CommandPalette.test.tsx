import React, { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPaletteProvider, useRegisterPaletteCommands, type PaletteCommand } from '../CommandPaletteProvider';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

beforeEach(() => {
  window.localStorage.clear();
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

function Registering({ commands }: { commands: PaletteCommand[] }) {
  useRegisterPaletteCommands(() => commands);
  return <button type="button">Page button</button>;
}

/** A page that can show or hide the component that registers its actions, to test cleanup on unmount. */
function Harness({ commands, showOwner = true }: { commands: PaletteCommand[]; showOwner?: boolean }) {
  return (
    <CommandPaletteProvider>
      {showOwner && <Registering commands={commands} />}
      <div className="monaco-editor"><textarea aria-label="editor" /></div>
    </CommandPaletteProvider>
  );
}

function mount(element: React.ReactElement) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(element));
}

function pressCtrlK(target: EventTarget = document.body) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
  });
}

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const combobox = () => document.querySelector<HTMLInputElement>('input[role="combobox"]');
const options = () => Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
function type(text: string) {
  const input = combobox()!;
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function press(key: string) {
  act(() => {
    combobox()!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
}

function makeCommands(run = vi.fn()) {
  return {
    run,
    commands: [
      { id: 'new', title: 'New conversation', group: 'Code Space', keywords: ['chat'], run: vi.fn() },
      { id: 'stop', title: 'Stop the run', group: 'Code Space', disabledReason: 'No run is in progress', run: vi.fn() },
      { id: 'theme', title: 'Switch to the light theme', group: 'Appearance', run },
    ] as PaletteCommand[],
  };
}

describe('command palette', () => {
  it('opens on Ctrl+K as a labelled dialog with a combobox over a listbox of actions', () => {
    mount(<Harness commands={makeCommands().commands} />);
    expect(dialog()).toBeNull();
    pressCtrlK();
    expect(dialog()?.getAttribute('aria-modal')).toBe('true');
    expect(combobox()?.getAttribute('aria-expanded')).toBe('true');
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    expect(options().map((option) => option.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('New conversation')]));
  });

  it('closes on a second Ctrl+K, and on Escape', () => {
    mount(<Harness commands={makeCommands().commands} />);
    pressCtrlK();
    pressCtrlK();
    expect(dialog()).toBeNull();
    pressCtrlK();
    press('Escape');
    expect(dialog()).toBeNull();
  });

  it('does not open from inside the code editor or the terminal, which keep their own Ctrl+K', () => {
    mount(<Harness commands={makeCommands().commands} />);
    pressCtrlK(document.querySelector('textarea')!);
    expect(dialog()).toBeNull();
    const terminal = document.createElement('div');
    terminal.className = 'xterm';
    const inner = document.createElement('textarea');
    terminal.appendChild(inner);
    document.body.appendChild(terminal);
    pressCtrlK(inner);
    expect(dialog()).toBeNull();
    terminal.remove();
  });

  it('filters by title and keywords and reports how many actions match, for screen readers', () => {
    mount(<Harness commands={makeCommands().commands} />);
    pressCtrlK();
    type('chat');
    expect(options().map((option) => option.textContent)).toEqual([expect.stringContaining('New conversation')]);
    expect(document.querySelector('[role="status"]')?.textContent).toMatch(/^1 action match/);
    type('zzzz');
    expect(options()).toHaveLength(0);
    expect(document.querySelector('[role="status"]')?.textContent).toMatch(/No actions match/);
  });

  it('moves the highlight with the arrow keys and points the combobox at it', () => {
    mount(<Harness commands={makeCommands().commands} />);
    pressCtrlK();
    const first = combobox()!.getAttribute('aria-activedescendant');
    press('ArrowDown');
    expect(combobox()!.getAttribute('aria-activedescendant')).not.toBe(first);
    press('ArrowUp');
    expect(combobox()!.getAttribute('aria-activedescendant')).toBe(first);
    expect(options().find((option) => option.id === first)?.getAttribute('aria-selected')).toBe('true');
  });

  it('runs the highlighted action on Enter, closes first, and remembers it as recent', () => {
    const { commands, run } = makeCommands();
    mount(<Harness commands={commands} />);
    pressCtrlK();
    type('light theme');
    press('Enter');
    expect(run).toHaveBeenCalledTimes(1);
    expect(dialog()).toBeNull();
    expect(JSON.parse(window.localStorage.getItem('codoptic.commandPalette.recent') ?? '[]')).toEqual(['theme']);
  });

  it('shows a disabled action with its reason and never runs it', () => {
    const { commands } = makeCommands();
    const stopRun = commands[1]!.run as ReturnType<typeof vi.fn>;
    mount(<Harness commands={commands} />);
    pressCtrlK();
    type('stop');
    const option = options()[0]!;
    expect(option.getAttribute('aria-disabled')).toBe('true');
    expect(option.textContent).toContain('No run is in progress');
    press('Enter');
    expect(stopRun).not.toHaveBeenCalled();
    expect(dialog()).not.toBeNull();
  });

  it('runs an action when it is clicked and ignores a click on a disabled one', () => {
    const { commands, run } = makeCommands();
    mount(<Harness commands={commands} />);
    pressCtrlK();
    act(() => options()[1]!.click());
    expect(dialog()).not.toBeNull();
    act(() => options()[2]!.click());
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('gives focus back to the element that had it before the palette opened', () => {
    mount(<Harness commands={makeCommands().commands} />);
    const button = document.querySelector('button')!;
    button.focus();
    pressCtrlK();
    expect(document.activeElement).toBe(combobox());
    press('Escape');
    expect(document.activeElement).toBe(button);
  });

  it('removes an unmounted page\'s actions, so they are not offered after it has gone', () => {
    function Toggle() {
      const [show, setShow] = useState(true);
      return (
        <>
          <button type="button" onClick={() => setShow(false)}>hide</button>
          <Harness commands={makeCommands().commands} showOwner={show} />
        </>
      );
    }
    mount(<Toggle />);
    act(() => document.querySelector<HTMLButtonElement>('button')!.click());
    pressCtrlK();
    expect(options()).toHaveLength(0);
    expect(document.querySelector('[role="status"]')?.textContent).toMatch(/No actions match/);
  });
});

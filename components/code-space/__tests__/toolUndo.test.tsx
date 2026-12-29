// @vitest-environment happy-dom
/** The Undo on a tool line for a memory just saved: on the collapsed line, one press, and a plain reason when it is refused. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolGroup } from '../AgentPanel';
import type { AgentTimelineItem } from '../agentTimeline';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

type Group = Extract<AgentTimelineItem, { kind: 'tool_group' }>;

function group(withUndo: boolean): Group {
  return {
    id: 'g1',
    kind: 'tool_group',
    text: 'Suggested a note',
    running: false,
    failed: 0,
    createdAt: 1,
    calls: [
      {
        id: 'c1',
        name: 'propose_memory_update',
        label: 'Saved memory memories/prefs.md',
        status: 'success',
        ...(withUndo ? { undo: { token: 'a'.repeat(32), label: 'Saved memory memories/prefs.md', expiresAt: Date.now() + 10_000, path: 'memories/prefs.md' } } : {}),
      },
    ],
  };
}

async function render(item: Group, onUndo?: (token: string) => Promise<string | null>) {
  await act(async () => {
    root.render(<ToolGroup item={item} onUndo={onUndo} />);
  });
}

describe('Undo on a Code Space tool line', () => {
  it('is offered on the collapsed line, without opening the group, and one press undoes it', async () => {
    const onUndo = vi.fn(async () => null);
    await render(group(true), onUndo);

    const undo = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Undo');
    expect(undo).toBeTruthy();
    await act(async () => undo!.click());

    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onUndo).toHaveBeenCalledWith('a'.repeat(32));
    expect(container.textContent).toContain('Undone: Saved memory memories/prefs.md');
    expect([...container.querySelectorAll('button')].some((button) => button.textContent === 'Undo')).toBe(false);
  });

  it('says plainly why an Undo was refused, and keeps the offer off the line as it was', async () => {
    const onUndo = vi.fn(async () => 'It changed since, so it stays as it is.');
    await render(group(true), onUndo);

    const undo = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Undo');
    await act(async () => undo!.click());

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toBe('It changed since, so it stays as it is.');
    expect(container.textContent).not.toContain('Undone');
  });

  it('shows no Undo for a call that changed nothing, or when the line has no way to undo', async () => {
    await render(group(false), vi.fn());
    expect([...container.querySelectorAll('button')].some((button) => button.textContent === 'Undo')).toBe(false);

    await render(group(true));
    expect([...container.querySelectorAll('button')].some((button) => button.textContent === 'Undo')).toBe(false);
  });
});

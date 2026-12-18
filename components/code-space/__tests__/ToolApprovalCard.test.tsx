import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovalCard, pickNextApprovalId } from '../ToolApprovalCard';
import type { PendingToolApproval } from '@/lib/code-space/toolApprovals';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const approval = (id: string): PendingToolApproval =>
  ({ toolCallId: id, tool: 'run_command', target: `cmd ${id}`, reason: 'needs approval' }) as PendingToolApproval;

let root: Root | null = null;
let container: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
  vi.unstubAllGlobals();
});

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function mount(initial: PendingToolApproval[], onResolved: (id: string) => void) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const render = (approvals: PendingToolApproval[]) =>
    act(() => {
      root!.render(
        <div>
          <ToolApprovalCard approvals={approvals} onResolved={onResolved} />
          <form data-agent-composer>
            <div contentEditable suppressContentEditableWarning data-testid="composer" tabIndex={0} />
          </form>
        </div>,
      );
    });
  render(initial);
  return render;
}

describe('pickNextApprovalId', () => {
  it('prefers the next card, then the previous, then none', () => {
    const list = [approval('a'), approval('b'), approval('c')];
    expect(pickNextApprovalId(list, 'a')).toBe('b');
    expect(pickNextApprovalId(list, 'c')).toBe('b');
    expect(pickNextApprovalId([approval('a')], 'a')).toBeNull();
    expect(pickNextApprovalId(list, 'zzz')).toBeNull();
  });
});

describe('ToolApprovalCard keyboard and focus', () => {
  it('Enter approves, Escape rejects, and focus moves to the next card then the composer', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    const resolved: string[] = [];
    const render = mount([approval('a'), approval('b')], (id) => resolved.push(id));

    const items = () => Array.from(document.querySelectorAll<HTMLLIElement>('li[tabindex="0"]'));
    act(() => items()[0]!.focus());
    act(() => {
      items()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();
    expect(String(fetchMock.mock.calls[0]![0])).toContain('/tool-calls/a/approve');
    expect(resolved).toEqual(['a']);

    render([approval('b')]);
    expect(document.activeElement).toBe(items()[0]!);

    act(() => {
      items()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flush();
    expect(String(fetchMock.mock.calls[1]![0])).toContain('/tool-calls/b/reject');

    render([]);
    expect(document.activeElement).toBe(document.querySelector('[data-testid="composer"]'));
  });

  it('does not hijack Enter pressed on an inner button', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    mount([approval('a')], () => undefined);
    const rejectButton = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Reject')!;
    act(() => {
      rejectButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the card and shows an alert when the server refuses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: 'Already resolved' }) }));
    const resolved: string[] = [];
    mount([approval('a')], (id) => resolved.push(id));
    const approve = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Approve')!;
    act(() => approve.click());
    await flush();
    expect(resolved).toEqual([]);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Already resolved');
  });
});

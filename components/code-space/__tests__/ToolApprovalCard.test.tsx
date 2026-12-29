import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolApprovalCard, pickNextApprovalId } from '../ToolApprovalCard';
import type { PendingToolApproval } from '@/lib/code-space/toolApprovals';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

const approval = (id: string): PendingToolApproval => ({
  toolCallId: id,
  tool: 'run_command',
  target: `cmd ${id}`,
  reason: 'needs approval',
  details: [],
  hiddenCharacters: 0,
  requestedAt: 0,
});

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
  it('Enter approves, and focus moves to the next card then the composer', async () => {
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

    // The Enter that approved card a is released before the next key on card b (one press, one decision).
    act(() => {
      document.querySelector('[data-testid="tool-approval-card"]')!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
      items()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();
    expect(String(fetchMock.mock.calls[1]![0])).toContain('/tool-calls/b/approve');

    render([]);
    expect(document.activeElement).toBe(document.querySelector('[data-testid="composer"]'));
  });

  it('Escape opens the reason step instead of declining at once', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    mount([approval('a')], () => {});
    const item = document.querySelector<HTMLLIElement>('li[tabindex="0"]')!;
    act(() => item.focus());
    act(() => {
      item.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await flush();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(document.querySelector('input[type="text"]')).not.toBeNull();
  });

  it('sends the reason the person typed with a rejection, word for word, and nothing when they typed none', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    mount([approval('a'), approval('b')], () => undefined);

    const press = (find: (button: HTMLButtonElement) => boolean, index = 0) => act(() => Array.from(document.querySelectorAll('button')).filter(find)[index]!.click());
    const decline = (button: HTMLButtonElement) => button.getAttribute('aria-label') === 'Decline';
    const send = (button: HTMLButtonElement) => button.textContent === 'Decline';
    press(decline);
    expect(fetchMock).not.toHaveBeenCalled();
    const field = document.querySelector<HTMLInputElement>('input[aria-label^="Why not?"]')!;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(field, '  Keep the old helper; do not rename it.  ');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    press(send);
    await flush();
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1].body))).toEqual({ reason: 'Keep the old helper; do not rename it.' });

    press(decline);
    press(send, 1);
    await flush();
    expect(JSON.parse(String(fetchMock.mock.calls[1]![1].body))).toEqual({});
  });

  it('does not hijack Enter pressed on an inner button', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    mount([approval('a')], () => undefined);
    const rejectButton = Array.from(document.querySelectorAll('button')).find((b) => b.getAttribute('aria-label') === 'Decline')!;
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
    const approve = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Allow once')!;
    act(() => approve.click());
    await flush();
    expect(resolved).toEqual([]);
    expect(document.querySelector('[role="alert"]')?.textContent).toBe('Already resolved');
  });
});

describe('ToolApprovalCard shows what will run (audit API-H2)', () => {
  it('shows a long command in full, not cut at 400 characters', () => {
    const long = `echo ${'x'.repeat(1500)} END-OF-COMMAND`;
    mount([{ ...approval('a'), target: long }], () => undefined);
    const body = document.querySelector<HTMLElement>('pre[role="region"][aria-label="Full command or change"]');
    expect(body?.textContent).toBe(long);
    expect(body?.textContent?.endsWith('END-OF-COMMAND')).toBe(true);
  });

  it('shows the directory the call runs in and every edit in full', () => {
    mount(
      [
        {
          ...approval('a'),
          tool: 'edit_file',
          target: 'src/app.ts',
          cwd: '/work/project/sub',
          details: [{ label: 'edit 1 of 1: src/app.ts', text: 'search:\nold line\n\nreplace:\nnew line' }],
        },
      ],
      () => undefined,
    );
    expect(document.body.textContent).toContain('/work/project/sub');
    const detail = document.querySelector<HTMLElement>('pre[aria-label="Full text: edit 1 of 1: src/app.ts"]');
    expect(detail?.textContent).toBe('search:\nold line\n\nreplace:\nnew line');
  });

  it('says how many hidden characters were escaped', () => {
    mount([{ ...approval('a'), target: 'rm -rf \\u202E', hiddenCharacters: 2 }], () => undefined);
    expect(document.querySelector('[role="note"]')?.textContent).toContain('2 hidden or control characters');
  });

  it('labels the card from its tool name and command, without hiding the content behind aria-label', () => {
    mount([approval('a')], () => undefined);
    const li = document.querySelector<HTMLLIElement>('li[tabindex="0"]')!;
    expect(li.hasAttribute('aria-label')).toBe(false);
    const title = document.getElementById(li.getAttribute('aria-labelledby')!);
    expect(title?.textContent).toBe('Run this command?');
    const body = document.getElementById(li.getAttribute('aria-describedby')!);
    expect(body?.textContent).toBe('cmd a');
  });

  it('one press makes one decision: a held key or a second press before release approves nothing more', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    const render = mount([approval('a'), approval('b')], () => undefined);
    const items = () => Array.from(document.querySelectorAll<HTMLLIElement>('li[tabindex="0"]'));
    act(() => items()[0]!.focus());
    act(() => {
      items()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();
    render([approval('b')]);
    // Enter still held on card b: a repeat, then a press with no release in between.
    act(() => {
      items()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true }));
      items()[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not decide a second card while the first request is still in flight', async () => {
    let finish: (value: unknown) => void = () => undefined;
    const fetchMock = vi.fn().mockReturnValue(new Promise((resolve) => (finish = resolve)));
    vi.stubGlobal('fetch', fetchMock);
    mount([approval('a'), approval('b')], () => undefined);
    const approve = Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Allow once')!;
    act(() => approve.click());
    const card = document.querySelectorAll<HTMLLIElement>('li[tabindex="0"]')[1]!;
    act(() => {
      card.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
      card.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ok: true, json: async () => ({}) }));
  });
});

describe('when the request declines itself', () => {
  it('says so only when there is a time limit', () => {
    mount([{ ...approval('a'), expiresAt: Date.now() + 600_000 }, approval('b')], () => {});
    expect(container!.textContent!.match(/Declined automatically at/g)).toHaveLength(1);
  });
});

describe('when the live screen is the person\'s turn', () => {
  it('puts Open the screen on an icon and keeps Mark done as words', () => {
    mount([{ ...approval('a'), yours: true, tool: 'user_browser', reason: 'Enter the code on the live page.' }], () => {});
    const open = Array.from(container!.querySelectorAll('button')).find((button) => button.getAttribute('aria-label') === 'Open the screen' || button.textContent?.trim() === 'Open the screen');
    expect(open).toBeTruthy();
    expect(open?.getAttribute('aria-label')).toBe('Open the screen');
    expect(open?.textContent?.trim()).toBe('');
    expect(container!.textContent).toContain('Mark done');
    expect(container!.querySelector('button[aria-label="Skip"]')).toBeTruthy();
  });
});

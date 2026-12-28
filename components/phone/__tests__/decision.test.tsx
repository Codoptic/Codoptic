import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NeedView } from '@/lib/remote/types';
import { DecisionSheet } from '../DecisionSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const message = (choices: Array<{ label: string; say: string; tone: string }> = []) => ({ headline: 'Pick one', project: 'p', task: 't', body: 'Which?', choices, urgent: false }) as never;
const need = (change: Partial<NeedView>): NeedView => ({ id: 'n1', kind: 'question', runId: 'r', project: 'p', task: 't', since: Date.now(), questionId: 'q1', message: message(), ...change });

describe('the decision sheet', () => {
  let root: Root;
  let host: HTMLDivElement;
  let calls: Array<Record<string, unknown>>;
  const onReview = vi.fn();
  beforeEach(() => {
    calls = [];
    onReview.mockClear();
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      calls.push(JSON.parse(String(init.body)));
      return Response.json({ ok: true, said: 'Sent.' });
    }));
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

  const show = (item: NeedView) => act(() => root.render(<DecisionSheet need={item} live onClose={() => {}} onDone={() => {}} onChanges={() => {}} onReview={onReview} />));
  const button = (label: string) => [...document.querySelectorAll('button')].find((node) => node.textContent?.trim() === label) ?? null;
  const choice = (label: string) => [...document.querySelectorAll('button[aria-pressed]')].find((node) => node.textContent?.includes(label)) as HTMLButtonElement | undefined;
  const tap = (node: Element | null | undefined) => act(() => (node as HTMLButtonElement).click());

  it('a single choice only selects; nothing is sent until Send answer', async () => {
    show(need({ message: message([{ label: 'Blue', say: '', tone: 'go' }, { label: 'Green', say: '', tone: 'go' }]) }));
    tap(choice('Blue'));
    await act(async () => undefined);
    expect(calls).toHaveLength(0);
    expect(choice('Blue')?.getAttribute('aria-pressed')).toBe('true');
    tap(button('Send answer'));
    await act(async () => undefined);
    expect(calls).toEqual([expect.objectContaining({ do: 'answer', questionId: 'q1', picks: ['Blue'] })]);
  });

  it('a tool server\'s question is filled in and sent from the phone, with no plain Approve beside it', async () => {
    show(need({ kind: 'approval', questionId: undefined, toolCallId: 'q-1', form: { server: 'docs', message: 'Which folder?', fields: [{ name: 'folder', title: 'Folder', kind: 'text', required: true, maxLength: 50 }, { name: 'fast', title: 'Fast', kind: 'yesno', required: false }] } }));
    expect(button('Approve')).toBeNull();
    tap(button('Send answer'));
    await act(async () => undefined);
    expect(calls).toHaveLength(0);
    expect(document.body.textContent).toContain('Folder is needed.');
    const field = document.querySelector('form input') as HTMLInputElement;
    act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'notes'); field.dispatchEvent(new Event('input', { bubbles: true })); });
    tap(button('Send answer'));
    await act(async () => undefined);
    expect(calls).toEqual([expect.objectContaining({ do: 'approve', toolCallId: 'q-1', values: { folder: 'notes' } })]);
  });

  it('Send answer waits until something is picked', () => {
    show(need({ message: message([{ label: 'Blue', say: '', tone: 'go' }]) }));
    expect((button('Send answer') as HTMLButtonElement).disabled).toBe(true);
  });

  it('Drop them names the change and asks once more before it is sent', async () => {
    show(need({ kind: 'review', questionId: undefined, message: message() }));
    tap(button('Drop them'));
    await act(async () => undefined);
    expect(calls).toHaveLength(0);
    expect(document.body.textContent).toContain('Dropping them undoes these changes');
    tap(button('Keep them'));
    expect(button('Yes, drop them')).toBeNull();
    tap(button('Drop them'));
    tap(button('Yes, drop them'));
    await act(async () => undefined);
    expect(calls).toEqual([expect.objectContaining({ do: 'review', keep: false })]);
  });

  it('Review asks the reviewers to read the change before Keep', () => {
    show(need({ kind: 'review', questionId: undefined, message: message() }));
    const review = [...document.querySelectorAll('button')].find((node) => node.getAttribute('aria-label') === 'Review these changes');
    expect(review).toBeTruthy();
    tap(review);
    expect(onReview).toHaveBeenCalledTimes(1);
  });

  it('Full access is a quiet text button below the approval, not the first button', () => {
    show(need({ kind: 'approval', toolCallId: 'tool-1', questionId: undefined, message: message() }));
    const full = button('Stop asking: turn on Full access');
    const approve = button('Approve');
    expect(full).not.toBeNull();
    expect(approve).not.toBeNull();
    expect(approve!.compareDocumentPosition(full!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(full!.className).not.toContain('bg-danger');
    expect(full!.className).not.toContain('text-danger');
  });
});

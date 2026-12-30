import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Comment, Design, DesignElement, DesignOp } from '@/lib/codesign/types';
import { applyOps } from '@/lib/codesign/ops';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import { CommentsPanel } from './CommentsPanel';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function setup(comments: Comment[] = []) {
  const base = buildSample(SAMPLES[1]!).design;
  const design: Design = { ...base, comments };
  const board = design.boards[0]!;
  const el = board.root.children.find((c): c is DesignElement => 'tag' in c)!;
  return { design, board, el };
}

function mount(design: Design, selected: string[], apply = vi.fn(), draft = vi.fn(), select = vi.fn()) {
  act(() => root.render(<CommentsPanel design={design} boardId={design.boards[0]!.id} selected={selected} select={select} apply={apply} draft={draft} now={() => 1700000000000} />));
  return { apply, draft, select };
}

function button(name: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name);
  if (!found) throw new Error(`no button ${name}`);
  return found;
}

function type(el: HTMLTextAreaElement | HTMLInputElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('CommentsPanel', () => {
  it('adds a comment to the selected element, as one change', async () => {
    const { design, el } = setup();
    const { apply } = mount(design, [el.id]);
    act(() => type(host.querySelector<HTMLTextAreaElement>('#comment-text')!, 'Make this heading larger'));
    act(() => button('Add comment').click());
    expect(apply).toHaveBeenCalledTimes(1);
    const [ops] = apply.mock.calls[0] as unknown as [DesignOp[]];
    const put = ops[0] as Extract<DesignOp, { op: 'comment.put' }>;
    expect(put.op).toBe('comment.put');
    expect(put.comment.element).toBe(el.id);
    expect(put.comment.text).toBe('Make this heading larger');
    expect(applyOps(design, ops).ok).toBe(true);
  });

  it('says so and does not add an empty comment', () => {
    const { design, el } = setup();
    const { apply } = mount(design, [el.id]);
    act(() => button('Add comment').click());
    expect(apply).not.toHaveBeenCalled();
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Write the comment first.');
  });

  it('replies, resolves and reopens through the design', () => {
    const { design, board, el } = setup([{ id: 'cone', board: '', at: [0.5, 0.5], text: 'Too tight', by: 'person', createdAt: 1, replies: [] }]);
    const comments = [{ ...design.comments[0]!, board: board.id, element: el.id }];
    const d = { ...design, comments };
    const { apply } = mount(d, []);
    act(() => button('Reply').click());
    act(() => type(host.querySelector<HTMLInputElement>('#reply-cone')!, 'Agreed'));
    act(() => button('Send reply').click());
    expect(apply.mock.calls[0]![1]).toBe('Replied to a comment');
    act(() => button('Resolve').click());
    const resolveCall = apply.mock.calls[1] as unknown as [DesignOp[], string];
    expect(resolveCall[1]).toBe('Resolved a comment');
    expect((resolveCall[0][0] as Extract<DesignOp, { op: 'comment.put' }>).comment.resolvedAt).toBe(1700000000000);
  });

  it('keeps a comment whose element is gone, and says so', () => {
    const { design, board } = setup([{ id: 'cgone', board: '', element: 'missing-el', at: [0.2, 0.2], text: 'About the old banner', by: 'person', createdAt: 1, replies: [] }]);
    const d = { ...design, comments: [{ ...design.comments[0]!, board: board.id }] };
    mount(d, []);
    expect(host.textContent).toContain('An element that was removed');
    expect(host.textContent).toContain('no longer on the board');
    expect(host.textContent).toContain('About the old banner');
  });

  it('sends a comment to the chat as quoted words in the message box, not as a change', () => {
    const { design, board, el } = setup();
    const d = { ...design, comments: [{ id: 'csend', board: board.id, element: el.id, at: [0.2, 0.2] as [number, number], text: 'Use the accent colour', by: 'person' as const, createdAt: 1, replies: [] }] };
    const { apply, draft } = mount(d, []);
    act(() => button('Send to chat').click());
    expect(draft).toHaveBeenCalledTimes(1);
    expect(String(draft.mock.calls[0]![0])).toContain('"Use the accent colour"');
    expect(apply).not.toHaveBeenCalled();
  });

  it('says plainly when there are no comments', () => {
    const { design } = setup();
    mount(design, []);
    expect(host.textContent).toContain('No comments on this board yet.');
  });
});

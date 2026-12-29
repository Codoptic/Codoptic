// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Approval } from '@/lib/tic/types';
import { Conversation, type ConversationProps } from '../Conversation';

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

const approval = (id: string, preview: string, kind: Approval['kind'] = 'send'): Approval => ({
  id, tool: 'mail.send', kind, preview, why: 'You asked.', canRemember: false, status: 'waiting',
} as unknown as Approval);

function props(approvals: Approval[]): ConversationProps {
  return {
    name: 'Tic', entries: [], approvals, pending: [], queued: [], live: null, busy: false, slow: false, answering: null, now: 0,
    greeting: 'Hello', face: { state: 'idle', colour: '#3366ff', look: 'tick' } as ConversationProps['face'],
    onAnswer: vi.fn(), onSuggest: vi.fn(), onChoose: vi.fn(), onOwnAnswer: vi.fn(), onEdit: vi.fn(), onRetry: vi.fn(), onStop: vi.fn(), onUnqueue: vi.fn(),
  } as ConversationProps;
}

const notice = () => container.querySelector('p[role="status"].sr-only')?.textContent ?? '';

describe('a new approval is announced once', () => {
  it('says nothing for approvals already waiting when the page opens', async () => {
    await act(async () => { root.render(<Conversation {...props([approval('a1', 'Send to Sam')])} />); });
    expect(notice()).toBe('');
  });

  it('announces a new approval with its kind and first line, and not again on the next render', async () => {
    await act(async () => { root.render(<Conversation {...props([approval('a1', 'Send to Sam')])} />); });
    await act(async () => { root.render(<Conversation {...props([approval('a1', 'Send to Sam'), approval('a2', 'Delete the draft\nand the copy', 'delete')])} />); });
    expect(notice()).toBe('Tic is waiting for your yes. Delete: Delete the draft');
    await act(async () => { root.render(<Conversation {...props([approval('a1', 'Send to Sam'), approval('a2', 'Delete the draft\nand the copy', 'delete')])} />); });
    expect(notice()).toBe('Tic is waiting for your yes. Delete: Delete the draft');
  });
});

describe('the approve button names the action', () => {
  it('reads Yes, delete it for a delete', async () => {
    await act(async () => { root.render(<Conversation {...props([approval('a1', 'Delete the draft', 'delete')])} />); });
    const names = Array.from(container.querySelectorAll('button')).map((item) => item.textContent?.trim());
    expect(names).toContain('Yes, delete it');
    expect(names).toContain('Decline');
  });
});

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

const NOW = 1_800_000_000_000;

const approval = (expiresAt: number): Approval => ({
  id: 'a1', tool: 'mail.send', kind: 'send', preview: 'Send to Sam', why: 'You asked.', canRemember: false, status: 'waiting', expiresAt,
} as unknown as Approval);

function props(approvals: Approval[]): ConversationProps {
  return {
    name: 'Tic', entries: [], approvals, pending: [], queued: [], live: null, busy: false, slow: false, answering: null, now: NOW,
    greeting: 'Hello', face: { state: 'idle', colour: '#3366ff', look: 'tick' } as ConversationProps['face'],
    onAnswer: vi.fn(), onSuggest: vi.fn(), onChoose: vi.fn(), onOwnAnswer: vi.fn(), onEdit: vi.fn(), onRetry: vi.fn(), onStop: vi.fn(), onUnqueue: vi.fn(),
  } as ConversationProps;
}

const text = () => container.textContent ?? '';

describe('an approval card says when it lapses', () => {
  it('shows the time it lapses while it can still be answered', async () => {
    await act(async () => { root.render(<Conversation {...props([approval(NOW + 10 * 60_000)])} />); });
    expect(text()).toContain('Lapses at');
    expect(text()).not.toContain('has expired');
  });

  it('says plainly that it has expired once the time has passed', async () => {
    await act(async () => { root.render(<Conversation {...props([approval(NOW - 1)])} />); });
    expect(text()).toContain('This has expired.');
    expect(text()).not.toContain('Lapses at');
  });
});

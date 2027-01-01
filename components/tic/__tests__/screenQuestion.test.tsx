// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { ScreenQuestion } from '@/lib/tic/types';
import { Conversation, type ConversationProps } from '../Conversation';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('a tool server question on the Tic screen', () => {
  it('shows in a new, empty conversation, in place of the starters, and is named once', async () => {
    const question = { id: 1, server: 'maps', prompt: 'The app maps asks (this goes to maps): Which city?', at: 0, fields: [{ name: 'city', title: 'City', kind: 'text', required: true, maxLength: 100 }] } as ScreenQuestion;
    const props = {
      name: 'Tic', entries: [], approvals: [], pending: [], queued: [], live: null, busy: false, slow: false, answering: null, now: 0,
      greeting: 'Hello', face: { state: 'idle', colour: '#3366ff', look: 'tick' }, questions: [question], onQuestion: vi.fn(),
      onAnswer: vi.fn(), onSuggest: vi.fn(), onChoose: vi.fn(), onOwnAnswer: vi.fn(), onEdit: vi.fn(), onRetry: vi.fn(), onStop: vi.fn(), onUnqueue: vi.fn(),
    } as unknown as ConversationProps;
    const container = document.body.appendChild(document.createElement('div'));
    const root = createRoot(container);
    await act(async () => { root.render(<Conversation {...props} />); });
    expect(container.textContent).toContain('Which city?');
    expect(container.querySelectorAll('[aria-label="Question from maps"]')).toHaveLength(1);
    act(() => root.unmount());
    container.remove();
  });
});

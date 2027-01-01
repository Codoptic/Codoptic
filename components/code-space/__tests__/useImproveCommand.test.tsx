import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as typeof globalThis & { React: typeof React }).React = React;

vi.mock('@/lib/code-space/client/improveRequests', () => ({
  proposeImproveCard: vi.fn(async () => ({ card: null, unreachable: false })),
}));

import { proposeImproveCard } from '@/lib/code-space/client/improveRequests';
import { useImproveCommand, type OpenImproveCard } from '../useImproveCommand';

// V2_J point 2: /improve in a new chat works: the conversation is made the way the first message makes it, then the card opens.
// Closing the card without starting leaves no empty conversation behind.

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

function mount(options: { startConversation?: () => string | undefined; dropConversation?: (id: string) => void }) {
  const result: { current: ReturnType<typeof useImproveCommand> | null } = { current: null };
  const notices: Array<{ text: string } | null> = [];
  function Harness() {
    result.current = useImproveCommand({
      projectRootPath: '/p/fair',
      sessionId: undefined,
      setReviewNotice: (notice) => notices.push(notice),
      box: { empty: () => undefined, restore: () => undefined },
      ...options,
    });
    return null;
  }
  const container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root!.render(<Harness />));
  return { result, notices };
}

describe('/improve in a new chat (V2_J point 2)', () => {
  it('makes the conversation and opens the card on it, with no "send one message first"', () => {
    const started = vi.fn(() => 'chat-new');
    const { result, notices } = mount({ startConversation: started });
    act(() => result.current!.runImproveCommand('make the bench faster'));
    expect(started).toHaveBeenCalledTimes(1);
    expect((result.current!.improveCard as OpenImproveCard | null)?.sessionId).toBe('chat-new');
    expect(notices.some((notice) => notice?.text.includes('Send one message first'))).toBe(false);
  });

  it('removes the conversation it made when the card is closed without starting', () => {
    const dropped = vi.fn();
    const { result } = mount({ startConversation: () => 'chat-new', dropConversation: dropped });
    act(() => result.current!.runImproveCommand('make the bench faster'));
    act(() => result.current!.closeImproveCard());
    expect(dropped).toHaveBeenCalledWith('chat-new');
  });

  it('still refuses when no conversation can be made', () => {
    const { result, notices } = mount({});
    act(() => result.current!.runImproveCommand('make the bench faster'));
    expect(result.current!.improveCard).toBeNull();
    expect(notices.some((notice) => notice?.text.includes('Send one message first'))).toBe(true);
  });

  it('a folder that cannot start a run is told why, not that the sentence has no number', async () => {
    vi.mocked(proposeImproveCard).mockResolvedValueOnce({ card: null, unreachable: false, refused: 'This folder is not a git project.' });
    const { result } = mount({ startConversation: () => 'chat-new' });
    await act(async () => result.current!.runImproveCommand('make the bench faster'));
    expect(result.current!.improveCard?.card.reason).toBe('This folder is not a git project.');
  });
});

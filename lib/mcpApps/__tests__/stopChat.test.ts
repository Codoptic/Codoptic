import { beforeEach, describe, expect, it } from 'vitest';
import { claimLive, isLive, releaseLive, resetLiveForTests, stopConversationLive, subscribeLive } from '../liveCards';

describe('Stop in a chat ends only that chat\'s app cards (liveCards.ts)', () => {
  beforeEach(() => resetLiveForTests());

  it('the cards of the other chat on the page stay live and are not told', () => {
    claimLive('a1', 3, 'chat-a');
    claimLive('b1', 3, 'chat-b');
    const told: string[] = [];
    const off = subscribeLive((event) => told.push(`${event.type}:${event.id}`));
    stopConversationLive('chat-a');
    off();
    expect(isLive('a1')).toBe(false);
    expect(isLive('b1')).toBe(true);
    expect(told).toEqual(['stopped:a1']);
  });

  it('a card with no chat is not stopped by any chat\'s Stop', () => {
    claimLive('page', 3);
    stopConversationLive('chat-a');
    expect(isLive('page')).toBe(true);
  });

  it('a card that was let go is no longer in its chat', () => {
    claimLive('a2', 3, 'chat-a');
    releaseLive('a2');
    claimLive('a3', 3, 'chat-a');
    stopConversationLive('chat-a');
    expect(isLive('a3')).toBe(false);
  });
});

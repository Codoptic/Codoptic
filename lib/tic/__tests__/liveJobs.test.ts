// @vitest-environment node
/** A picture job started in Tic's turn is listed on the live turn, so the chat can show its line while the picture is made. */
import { describe, expect, it } from 'vitest';
import { addLiveJob, endTurn, liveOf, startTurn } from '../live';

describe('the live turn lists its picture jobs', () => {
  it('shows a picture job while the turn runs, and drops it when the turn ends', () => {
    const ticId = `tic-live-${Date.now()}`;
    const turn = startTurn(ticId, 'mac');
    addLiveJob(ticId, 'job1234567');
    expect(liveOf(ticId)?.jobs).toEqual(['job1234567']);
    endTurn(ticId, turn, 'done');
    expect(liveOf(ticId)).toBeNull();
  });
});

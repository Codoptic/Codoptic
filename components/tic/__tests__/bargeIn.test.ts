import { describe, expect, it } from 'vitest';
import { initialTurn, turnReducer, type TurnState } from '../voiceTurn';

/** Gets a turn to the point where Tic is reading its reply aloud. A sentence counts once a space follows it. */
function speakingReply(text: string): TurnState {
  let s = turnReducer(initialTurn(), { type: 'start', needsTap: false });
  s = turnReducer(s, { type: 'speech' });
  s = turnReducer(s, { type: 'pause' });
  s = turnReducer(s, { type: 'heard', words: 'what time is it' });
  s = turnReducer(s, { type: 'sent', turn: s.turn, ok: true, baseline: null });
  s = turnReducer(s, { type: 'live', text, asked: 'what time is it' });
  return s;
}

/** Speaks over Tic, then the person says something and the words are sent. */
function interruptAndSend(s: TurnState, words: string): TurnState {
  let next = turnReducer(s, { type: 'interrupt' });
  next = turnReducer(next, { type: 'speech' });
  next = turnReducer(next, { type: 'pause' });
  return turnReducer(next, { type: 'heard', words });
}

describe('turnReducer: speaking over Tic', () => {
  it('stops the reply, listens at once, and keeps what was heard of it', () => {
    const s = speakingReply('It is three o’clock. The meeting starts at four. Shall I remind you?');
    expect(s.phase).toBe('speaking');
    const cut = turnReducer(s, { type: 'interrupt' });
    expect(cut.phase).toBe('listening');
    expect(cut.queue).toEqual([]);
    expect(cut.silenced).toBe(true);
    // The sentences being read when the person spoke are what they heard; the unread rest is not.
    expect(cut.interrupted).toBe('It is three o’clock. The meeting starts at four.');
  });

  it('does nothing when Tic is not speaking', () => {
    const s = turnReducer(initialTurn(), { type: 'start', needsTap: false });
    expect(turnReducer(s, { type: 'interrupt' })).toBe(s);
  });

  it('does not read the rest of the reply after the interruption', () => {
    let s = speakingReply('First sentence. ');
    s = turnReducer(s, { type: 'interrupt' });
    s = turnReducer(s, { type: 'live', text: 'First sentence. Second sentence. Third one.', asked: 'what time is it' });
    expect(s.queue).toEqual([]);
  });

  it('sends the heard text once, with the next words, and then forgets it', () => {
    let s = interruptAndSend(speakingReply('First sentence. '), 'wait, no');
    expect(s.interrupted).toBe('First sentence.');
    s = turnReducer(s, { type: 'sent', turn: s.turn, ok: true, baseline: null });
    expect(s.interrupted).toBeNull();
  });

  it('keeps what was heard when a send fails, so it can be tried again', () => {
    let s = interruptAndSend(speakingReply('First sentence. '), 'wait, no');
    s = turnReducer(s, { type: 'sent', turn: s.turn, ok: false, error: 'Try again.', baseline: null });
    expect(s.interrupted).toBe('First sentence.');
  });

  it('marks what was heard when the person presses stop', () => {
    const stopped = turnReducer(speakingReply('First sentence. Second sentence. '), { type: 'stop' });
    expect(stopped.interrupted).toBe('First sentence. Second sentence.');
  });
});

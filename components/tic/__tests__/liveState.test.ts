import { describe, expect, it } from 'vitest';
import { applyDelta, choiceOpen, faceStateOf, mergeSnapshot } from '../liveState';
import { dayOf, greetingOf } from '../labels';
import { isStreamEvent, retryDelayMs } from '../stream';
import type { ChoiceEntry, LiveTurn } from '../liveTypes';

const turn = (text: string, steps: LiveTurn['steps'] = []): LiveTurn => ({ turn: 't1', text, steps, startedAt: 1 });

describe('streamed text', () => {
  it('adds each piece when its start matches the text so far', () => {
    const first = applyDelta(null, { turn: 't1', at: 0, text: 'Hel' }, 5);
    expect(first).toEqual({ live: { turn: 't1', text: 'Hel', steps: [], startedAt: 5 }, resync: false });
    const second = applyDelta(first.live, { turn: 't1', at: 3, text: 'lo' }, 6);
    expect(second.live?.text).toBe('Hello');
    expect(second.resync).toBe(false);
  });

  it('asks for the whole view when a piece does not fit, and keeps what it had', () => {
    const current = turn('Hel');
    const gap = applyDelta(current, { turn: 't1', at: 9, text: 'x' }, 1);
    expect(gap.resync).toBe(true);
    expect(gap.live).toBe(current);
  });

  it('starts a fresh reply only from its first piece', () => {
    const lost = applyDelta(null, { turn: 't2', at: 4, text: 'x' }, 1);
    expect(lost.resync).toBe(true);
    expect(lost.live).toBeNull();
  });

  it('keeps the newer of the streamed and polled copies of the same reply', () => {
    const streamed = turn('Hello there');
    expect(mergeSnapshot(streamed, turn('Hello'))).toBe(streamed);
    const polled = turn('Hello there, Sam');
    expect(mergeSnapshot(streamed, polled)).toBe(polled);
    expect(mergeSnapshot(streamed, null)).toBeNull();
    expect(mergeSnapshot(null, turn('new'))?.text).toBe('new');
  });

  it('recognises frames the stream may send and nothing else', () => {
    expect(isStreamEvent({ type: 'delta', turn: 't', at: 0, text: '' })).toBe(true);
    expect(isStreamEvent({ type: 'view' })).toBe(true);
    expect(isStreamEvent({ type: 'other' })).toBe(false);
    expect(isStreamEvent(null)).toBe(false);
  });

  it('waits 1, 2, 4, 8 then 15 seconds between attempts to reconnect', () => {
    expect([0, 1, 2, 3, 4, 5, 9].map(retryDelayMs)).toEqual([1000, 2000, 4000, 8000, 15000, 15000, 15000]);
  });
});

describe('the face', () => {
  const base = { paused: false, asking: false, live: null, busy: false, recording: false, replied: false };

  it('follows the order: paused, asking, working, thinking, listening, done, ready', () => {
    expect(faceStateOf({ ...base, paused: true, asking: true, busy: true })).toBe('asleep');
    expect(faceStateOf({ ...base, asking: true, live: turn('', [{ id: 's', tool: 'x', done: false }]) })).toBe('asking');
    expect(faceStateOf({ ...base, busy: true, live: turn('', [{ id: 's', tool: 'x', done: false }]) })).toBe('working');
    expect(faceStateOf({ ...base, busy: true, live: turn('', [{ id: 's', tool: 'x', done: true }]) })).toBe('thinking');
    expect(faceStateOf({ ...base, busy: true, recording: true })).toBe('thinking');
    expect(faceStateOf({ ...base, recording: true })).toBe('listening');
    expect(faceStateOf({ ...base, replied: true })).toBe('done');
    // A goal between two of its turns is still work: the screen must not say Ready.
    expect(faceStateOf({ ...base, replied: true, jobs: true })).toBe('working');
    expect(faceStateOf({ ...base, asking: true, jobs: true })).toBe('asking');
    expect(faceStateOf(base)).toBe('idle');
  });
});

describe('choices and days', () => {
  const entry = (role: ChoiceEntry['role'], over: Partial<ChoiceEntry> = {}): ChoiceEntry => ({ id: `${role}-${Math.random()}`, at: 1, role, text: 'x', ...over });

  it('leaves choices open until the person writes after them', () => {
    const offer = entry('tic', { choices: { options: ['Yes', 'No'], multi: false } });
    expect(choiceOpen([offer], 0)).toBe(true);
    expect(choiceOpen([offer, entry('you')], 0)).toBe(false);
    expect(choiceOpen([entry('tic')], 0)).toBe(false);
  });

  it('says the time of day and the day of a message in plain words', () => {
    expect(greetingOf(7)).toBe('Good morning');
    expect(greetingOf(14)).toBe('Good afternoon');
    expect(greetingOf(20)).toBe('Good evening');
    expect(greetingOf(2)).toBe('Good evening');
    const now = new Date(2026, 11, 28, 12).getTime();
    expect(dayOf(new Date(2026, 11, 28, 9).getTime(), now)).toBe('Today');
    expect(dayOf(new Date(2026, 11, 27, 9).getTime(), now)).toBe('Yesterday');
    expect(dayOf(new Date(2026, 11, 20, 9).getTime(), now)).toMatch(/20 Dec/);
  });
});

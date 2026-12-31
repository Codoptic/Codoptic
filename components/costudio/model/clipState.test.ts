import { describe, expect, it } from 'vitest';
import type { Job, Shot, Take } from '@/lib/costudio/types';
import type { ClipSetupView } from '@/lib/costudio/clips/view';
import { clipIsOlder, clipStatus, clipWords, failedClip } from './clipState';

const take = (id: string, extra: Partial<Take> = {}): Take => ({ id, kind: 'still', asset: id, mime: 'image/png', width: 1, height: 1, by: 'local:zimage', prompt: 'rain on a window', costCents: 0, at: 1, ...extra });
const shot = (extra: Partial<Shot> = {}): Shot => ({
  id: 's1', name: 'Rain', scene: '', picture: 'rain on a window', action: '', references: [], line: '', title: null,
  seconds: 5, move: 'hold', cut: 'cut', takes: [take('t1')], still: 't1', clip: null, ...extra,
});
const view = (state: ClipSetupView['state'], extra: Partial<ClipSetupView> = {}): ClipSetupView => ({
  state, why: null, downloadBytes: null, freeBytes: null, memoryNeededGb: 32, step: null, stepNumber: 0, steps: 4, says: null, licences: [], ...extra,
});
const job = (extra: Partial<Job> = {}): Job => ({ id: 'j1', project: 'f1', kind: 'clip', shot: 's1', state: 'running', progress: 0.4, says: 'Making the clip, 40%', at: 1, ...extra });

describe('the clip button says what to do next for one shot', () => {
  it('shows the job while a clip of this shot is being made, before anything else', () => {
    expect(clipStatus(shot(), [job()], view('cannot', { why: 'Too little memory.' }))).toEqual({ kind: 'making', says: 'Making the clip, 40%', progress: 0.4, job: 'j1' });
  });

  it('ignores a clip job of another shot and a finished one', () => {
    expect(clipStatus(shot(), [job({ shot: 's2' }), job({ state: 'done' })], view('ready'))).toEqual({ kind: 'ready' });
  });

  it('says why a Mac that cannot make clips cannot, instead of offering a button', () => {
    expect(clipStatus(shot(), [], view('cannot', { why: 'This Mac has 16 GB of memory. Clips need 32 GB.' }))).toEqual({ kind: 'cannot', says: 'This Mac has 16 GB of memory. Clips need 32 GB.' });
  });

  it('asks for a picture first when the shot has no still', () => {
    expect(clipStatus(shot({ still: null }), [], view('ready'))).toEqual({ kind: 'noStill' });
  });

  it('offers the one-time set-up when not set up, and shows its step while it runs', () => {
    expect(clipStatus(shot(), [], view('notSetUp'))).toEqual({ kind: 'notSetUp' });
    expect(clipStatus(shot(), [], view('settingUp', { step: 'Downloading the model', stepNumber: 2 }))).toEqual({ kind: 'settingUp', says: 'Setting up: Downloading the model' });
    expect(clipStatus(shot(), [], view('settingUp', { says: 'Step 2 of 4' }))).toEqual({ kind: 'settingUp', says: 'Step 2 of 4' });
  });

  it('is ready when the set-up is done and the shot has a still', () => {
    expect(clipStatus(shot(), [], view('ready'))).toEqual({ kind: 'ready' });
  });

  it('is loading until the set-up has been read', () => {
    expect(clipStatus(shot(), [], null)).toEqual({ kind: 'loading' });
  });
});

describe('the last clip of a shot', () => {
  const done = (extra: Partial<Job> = {}): Job => ({ id: 'c0', project: 'f1', kind: 'clip', shot: 's1', state: 'done', progress: 1, says: 'Clip ready', at: 1, endedAt: 2, ...extra });
  it('is failed when the last clip job of this shot failed, with its reason', () => {
    const failed = done({ id: 'c2', state: 'failed', says: 'This Mac ran out of memory. Close other apps and try again.', at: 5, endedAt: 6 });
    expect(failedClip(shot(), [done(), failed])).toEqual(failed);
  });
  it('is not failed when a later clip of this shot was made, or the failure is of another shot', () => {
    expect(failedClip(shot(), [done({ state: 'failed', endedAt: 2 }), done({ id: 'c3', endedAt: 9, at: 9 })])).toBeUndefined();
    expect(failedClip(shot(), [done({ state: 'failed', shot: 's2' })])).toBeUndefined();
  });
});

describe('a clip older than its picture', () => {
  const clipTake = (prompt: string, at: number): Take => ({ id: 'c1', kind: 'clip', asset: 'v', mime: 'video/mp4', width: 832, height: 480, seconds: 5, by: 'local:fastwan2.2-ti2v-5b', prompt, costCents: 0, at });
  const withStill = (stillAt: number): Shot => shot({ takes: [take('t1', { at: stillAt })], still: 't1' });

  it('is older when its picture words changed since it was made', () => {
    const s = withStill(1);
    expect(clipIsOlder(clipTake(clipWords(s), 5), s)).toBe(false);
    expect(clipIsOlder(clipTake('rain on a door\n', 5), s)).toBe(true);
  });

  it('is older when its action changed since it was made', () => {
    const s = withStill(1);
    expect(clipIsOlder(clipTake(clipWords(s), 5), { ...s, action: 'the drops run down' })).toBe(true);
  });

  it('is older when a newer still was chosen after the clip was made', () => {
    expect(clipIsOlder(clipTake(clipWords(withStill(9)), 5), withStill(9))).toBe(true);
    expect(clipIsOlder(clipTake(clipWords(withStill(1)), 5), withStill(1))).toBe(false);
  });
});

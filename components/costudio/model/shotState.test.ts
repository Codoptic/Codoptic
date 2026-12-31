import { describe, expect, it } from 'vitest';
import type { Job, Shot, Take } from '@/lib/costudio/types';
import { chosenStill, firstWords, pictureState } from './shotState';

const take = (id: string, prompt: string): Take => ({ id, kind: 'still', asset: 'h', mime: 'image/png', width: 1, height: 1, by: 'x', prompt, costCents: 0, at: 1 });
const shot = (extra: Partial<Shot> = {}): Shot => ({
  id: 's1', name: 'Rain', scene: '', picture: 'rain on a window', action: '', references: [], line: '', title: null,
  seconds: 5, move: 'hold', cut: 'cut', takes: [], still: null, clip: null, ...extra,
});
const job = (state: Job['state'], says = '', progress: number | null = null): Job => ({ id: 'j', project: 'p', kind: 'still', shot: 's1', state, progress, says, at: 1 });

describe('shot picture state', () => {
  it('is empty with no picture and no job', () => {
    expect(pictureState(shot(), [])).toEqual({ state: 'empty', says: 'No picture yet' });
  });

  it('is making while a job for the shot runs, with its progress', () => {
    const s = pictureState(shot(), [job('running', 'Drawing the picture', 0.4)]);
    expect(s.state).toBe('making');
    expect(s.says).toBe('Drawing the picture');
  });

  it('is failed with the reason from the job, so the card can say why', () => {
    expect(pictureState(shot(), [job('failed', 'The picture model is not set up. Open Settings.')])).toEqual({
      state: 'failed', says: 'The picture model is not set up. Open Settings.',
    });
  });

  it('is ready when a chosen still exists, and older when the words changed after it was made', () => {
    const made = shot({ takes: [take('t1', 'rain on a window')], still: 't1' });
    expect(pictureState(made, []).state).toBe('ready');
    const changed = { ...made, picture: 'sunny street' };
    expect(pictureState(changed, [])).toEqual({ state: 'older', says: 'Words changed since this picture was made' });
  });

  it('finds the chosen still, and none when no take is chosen', () => {
    expect(chosenStill(shot({ takes: [take('t1', 'x')], still: 't1' }))?.id).toBe('t1');
    expect(chosenStill(shot({ takes: [take('t1', 'x')] }))).toBeUndefined();
  });

  it('shows the first words of a line in a short cut', () => {
    expect(firstWords('one two three four five six seven eight nine')).toBe('one two three four five six seven eight…');
    expect(firstWords('short')).toBe('short');
    expect(firstWords('')).toBe('');
  });
});

describe('a clip job is not a picture job', () => {
  it('does not make the picture look like it is being made, or failed, when a clip is', () => {
    const clipJob = (state: 'running' | 'failed'): Job => ({ id: 'c1', project: 'p', kind: 'clip', shot: 's1', state, progress: 0.3, says: 'Making the clip', at: 1 });
    const shot = { id: 's1', picture: 'rain', takes: [], still: null } as unknown as Shot;
    expect(pictureState(shot, [clipJob('running')])).toEqual({ state: 'empty', says: 'No picture yet' });
    expect(pictureState(shot, [clipJob('failed')])).toEqual({ state: 'empty', says: 'No picture yet' });
  });
});

describe('a clip in the film is what the picture says', () => {
  it('says the clip is in the film, not that the still is ready', () => {
    const clip = { id: 'c1', kind: 'clip', asset: 'v', mime: 'video/mp4', width: 1, height: 1, by: 'local:x', prompt: 'rain', costCents: 0, at: 2 } as Take;
    const s = { id: 's1', picture: 'rain', takes: [take('t1', 'rain'), clip], still: 't1', clip: 'c1' } as unknown as Shot;
    expect(pictureState(s, [])).toEqual({ state: 'ready', says: 'Clip in film' });
  });
});

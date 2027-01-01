/**
 * The player reads its lines, gains and voices from the same rules as the export (film.ts, timeline.ts, mix.ts). These tests put
 * a film through the real planner and check the player's schedule against it: where each line is heard on the film's clock, which
 * voice says it, and the gains used.
 */
import { describe, expect, it } from 'vitest';
import { apply } from '@/lib/costudio/ops';
import { place, type Spoken } from '@/lib/costudio/timeline';
import { MUSIC_GAIN, musicLevelGain, voiceGainOf } from '@/lib/costudio/mix';
import { project, shot } from '@/lib/costudio/__tests__/fixtures';
import { lineAt, lineRequests } from './playback';
import { FilmSound, type AudioLike } from './sound';

class FakeAudio implements AudioLike {
  paused = true;
  volume = 1;
  preload = '';
  constructor(public src: string, public duration = 60, public currentTime = 0) {}
  play() { this.paused = false; }
  pause() { this.paused = true; }
}

/** A 10 s shot with an 8 s line, split at 4 s: the line belongs to the first half and runs on across the cut. */
function carriedFilm() {
  const line = 'one two three four five six seven eight';
  const spoken: Spoken = { s1: { seconds: 8, words: line.split(' ').map((text, i) => ({ text, start: i, end: i + 1 })) } };
  const base = project({ shots: [shot('s1', { seconds: 10, line }), shot('s2', { seconds: 4, line: 'short' })] });
  const split = apply(base, [{ op: 'split_shot', id: 's1', at: 4 }], { spoken, newId: () => 'n1' });
  if (!split.ok) throw new Error(split.error);
  const speech: Spoken = { ...spoken, s2: { seconds: 1, words: [{ text: 'short', start: 0, end: 1 }] } };
  return { film: split.project, plan: place(split.project, speech), spoken: speech };
}

describe('the player hears each line where the export places it', () => {
  it('a line that runs on across a split cut is heard in the second half, not cut at the cut', () => {
    const { plan, spoken } = carriedFilm();
    const secs = (id: string) => spoken[id]?.seconds;
    // The first half is 4 s long; the line is 8 s. At 5 s the first half has ended but the line has not.
    expect(lineAt(plan.placed, secs, 5)).toEqual({ shot: 's1', local: 5 });
    expect(lineAt(plan.placed, secs, 7.9)).toEqual({ shot: 's1', local: 7.9 });
  });

  it('a line that starts later than its shot is heard from its own start, whatever shot the clock is in', () => {
    // The shot starts at 5 s; its line starts at 7 s, when the line before it stops. Placed as place() would place it.
    const placed = [
      { shot: 's1', start: 0, seconds: 5, overlap: 0, words: [], speech: 0 },
      { shot: 's2', start: 5, seconds: 4, overlap: 0, words: [], speech: 7 },
    ];
    const secs = (id: string) => (id === 's1' ? 7 : 1);
    expect(lineAt(placed, secs, 6.9)).toEqual({ shot: 's1', local: 6.9 });
    expect(lineAt(placed, secs, 7.5)).toEqual({ shot: 's2', local: 0.5 });
    expect(lineAt(placed, secs, 5.5)).toEqual({ shot: 's1', local: 5.5 });
  });

  it('after a line ends, nothing is heard until the next line', () => {
    const { plan, spoken } = carriedFilm();
    const secs = (id: string) => spoken[id]?.seconds;
    expect(lineAt(plan.placed, secs, 9.2)).toBeNull();
  });
});

describe('the player says each shot in the voice the shot has', () => {
  it('asks for a shot\'s own voice and the film voice for the rest', () => {
    const film = project({ shots: [shot('s1', { line: 'Hello.', voice: 'Daniel' }), shot('s2', { line: 'Hi.' })] });
    const requests = lineRequests(film);
    expect(requests).toEqual([
      { shot: 's1', text: 'Hello.', tag: 'Daniel|170' },
      { shot: 's2', text: 'Hi.', tag: 'Samantha|170' },
    ]);
  });
});

describe('the player applies the same levels as the export', () => {
  function setup() {
    const made: FakeAudio[] = [];
    const sound = new FilmSound((src) => {
      const a = new FakeAudio(src);
      made.push(a);
      return a;
    });
    return { sound, made };
  }

  it('the voice is at the voice level, above 1 too', () => {
    const { sound, made } = setup();
    sound.setVoiceLevel(voiceGainOf(1.5));
    sound.setLine('s1', 'line.m4a', 3);
    sound.sync({ t: 0, playing: true, line: { shot: 's1', local: 0 }, seek: true });
    expect(made[0]!.volume).toBeCloseTo(1.5, 6);
  });

  it('music under the voice is lowered by the music-under level, as in the export', () => {
    const { sound, made } = setup();
    sound.setMusic('bed.m4a', 0.5, 0.5);
    sound.sync({ t: 0, playing: true, line: null, seek: true });
    const music = made[0]!;
    expect(music.volume).toBeCloseTo(musicLevelGain(0.5) * 0.5, 6);
    expect(MUSIC_GAIN).toBe(0.6);
  });
});

import { describe, expect, it } from 'vitest';
import { DRIFT_SECONDS, DUCK_GAIN, FilmSound, MUSIC_GAIN, musicTimeAt, type AudioLike } from './sound';

/** A stand-in for an audio element: play and pause flip `paused`, and the position is kept as the browser keeps it. */
class FakeAudio implements AudioLike {
  paused = true;
  volume = 1;
  preload = '';
  plays = 0;
  constructor(public src: string, public duration: number = 60, public currentTime = 0) {}
  play() { this.plays += 1; this.paused = false; }
  pause() { this.paused = true; }
}

function setup() {
  const made: FakeAudio[] = [];
  const sound = new FilmSound((src) => {
    const a = new FakeAudio(src);
    made.push(a);
    return a;
  });
  return { sound, made };
}

describe('the music follows the film clock', () => {
  it('loops the music the way the export does', () => {
    expect(musicTimeAt(70, 60)).toBeCloseTo(10, 6);
    expect(musicTimeAt(12, Number.NaN)).toBe(12);
    expect(musicTimeAt(-1, 60)).toBe(0);
  });

  it('starts the music where the film is, and does not restart it on play or pause', () => {
    const { sound, made } = setup();
    sound.setMusic('music.m4a', 1);
    const music = made[0]!;
    sound.sync({ t: 12, playing: true, line: null, seek: true });
    expect(music.currentTime).toBe(12);
    expect(music.paused).toBe(false);
    sound.sync({ t: 12.5, playing: false, line: null, seek: false });
    expect(music.paused).toBe(true);
    // Play again: the music is where the film is, within the drift allowed, not back at its start.
    sound.sync({ t: 12.5, playing: true, line: null, seek: false });
    expect(Math.abs(music.currentTime - 12.5)).toBeLessThanOrEqual(DRIFT_SECONDS);
    expect(made).toHaveLength(1);
  });

  it('moves the music with a seek, and keeps it on the clock while it plays', () => {
    const { sound, made } = setup();
    sound.setMusic('music.m4a', 1);
    const music = made[0]!;
    sound.sync({ t: 5, playing: true, line: null, seek: false });
    sound.sync({ t: 30, playing: true, line: null, seek: true });
    expect(music.currentTime).toBe(30);
    music.currentTime = 30.9; // the browser drifted by more than allowed
    sound.sync({ t: 31, playing: true, line: null, seek: false });
    expect(Math.abs(music.currentTime - 31)).toBeLessThanOrEqual(DRIFT_SECONDS);
  });

  it('lowers the music under a spoken line, as the export does, and brings it back after', () => {
    const { sound, made } = setup();
    sound.setMusic('music.m4a', 0.5);
    sound.setLine('s1', 'line.wav', 3);
    const music = made[0]!;
    sound.sync({ t: 0.5, playing: true, line: { shot: 's1', local: 0.5 }, seek: true });
    expect(music.volume).toBeCloseTo(0.5 * MUSIC_GAIN * DUCK_GAIN, 6);
    sound.sync({ t: 4, playing: true, line: null, seek: false });
    expect(music.volume).toBeCloseTo(0.5 * MUSIC_GAIN, 6);
  });
});

describe('each spoken line is its own sound, kept to the film clock', () => {
  it('starts a line at its shot, at the same place in the line as the film', () => {
    const { sound, made } = setup();
    sound.setLine('s1', 'a.wav', 4);
    sound.setLine('s2', 'b.wav', 4);
    sound.sync({ t: 10, playing: true, line: { shot: 's1', local: 1 }, seek: true });
    const a = made[0]!;
    const b = made[1]!;
    expect(a.paused).toBe(false);
    expect(a.currentTime).toBe(1);
    expect(b.paused).toBe(true);
    sound.sync({ t: 12, playing: true, line: { shot: 's2', local: 0 }, seek: false });
    expect(a.paused).toBe(true);
    expect(b.paused).toBe(false);
    expect(b.currentTime).toBe(0);
  });

  it('seeks inside the line when the person moves the slider, and stops when the line has been said', () => {
    const { sound, made } = setup();
    sound.setLine('s1', 'a.wav', 4);
    sound.sync({ t: 0, playing: true, line: { shot: 's1', local: 0 }, seek: true });
    sound.sync({ t: 2.5, playing: true, line: { shot: 's1', local: 2.5 }, seek: true });
    expect(made[0]!.currentTime).toBe(2.5);
    sound.sync({ t: 4.2, playing: true, line: { shot: 's1', local: 4.2 }, seek: false });
    expect(made[0]!.paused).toBe(true);
  });

  it('moves the music and the line with a seek while the film is paused, so they are in place when it plays', () => {
    const { sound, made } = setup();
    sound.setMusic('music.m4a', 1);
    sound.setLine('s1', 'a.wav', 4);
    sound.sync({ t: 0, playing: false, line: { shot: 's1', local: 0 }, seek: false });
    sound.sync({ t: 7, playing: false, line: { shot: 's1', local: 1.5 }, seek: true });
    expect(made[0]!.currentTime).toBe(7);
    expect(made[1]!.currentTime).toBe(1.5);
    expect(made[0]!.paused).toBe(true);
    expect(made[1]!.paused).toBe(true);
  });

  it('pauses every sound when the film is paused, and plays again from the same place', () => {
    const { sound, made } = setup();
    sound.setLine('s1', 'a.wav', 4);
    sound.sync({ t: 1, playing: true, line: { shot: 's1', local: 1 }, seek: true });
    sound.sync({ t: 1.2, playing: false, line: { shot: 's1', local: 1.2 }, seek: false });
    expect(made[0]!.paused).toBe(true);
    sound.sync({ t: 1.2, playing: true, line: { shot: 's1', local: 1.2 }, seek: false });
    expect(made[0]!.paused).toBe(false);
    expect(Math.abs(made[0]!.currentTime - 1.2)).toBeLessThanOrEqual(DRIFT_SECONDS);
  });

  it('keeps a line already loaded for the same file, and replaces it when the file changes', () => {
    const { sound, made } = setup();
    sound.setLine('s1', 'a.wav', 4);
    sound.setLine('s1', 'a.wav', 4.5);
    expect(made).toHaveLength(1);
    sound.setLine('s1', 'a2.wav', 4.5);
    expect(made).toHaveLength(2);
    expect(made[0]!.paused).toBe(true);
  });

  it('forgets the lines of shots that are gone, and a dropped line is silent', () => {
    const { sound } = setup();
    sound.setLine('s1', 'a.wav', 4);
    sound.setLine('s2', 'b.wav', 4);
    sound.keepLines(new Set(['s2']));
    expect(sound.hasLine('s1')).toBe(false);
    expect(sound.hasLine('s2')).toBe(true);
    sound.dropLine('s2');
    expect(sound.hasLine('s2')).toBe(false);
  });

  it('does not keep asking the browser to play an element it has refused, until a seek or a stop', async () => {
    const made: FakeAudio[] = [];
    const sound = new FilmSound((src) => {
      const a = new FakeAudio(src);
      a.play = () => { a.plays += 1; return Promise.reject(new Error('no gesture')); };
      made.push(a);
      return a;
    });
    sound.setLine('s1', 'a.wav', 4);
    sound.sync({ t: 0, playing: true, line: { shot: 's1', local: 0 }, seek: true });
    await Promise.resolve();
    await Promise.resolve();
    sound.sync({ t: 0.1, playing: true, line: { shot: 's1', local: 0.1 }, seek: false });
    sound.sync({ t: 0.2, playing: true, line: { shot: 's1', local: 0.2 }, seek: false });
    expect(made[0]!.plays).toBe(1);
  });
});

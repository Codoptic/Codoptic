/**
 * The film's sound in the editor. One music element is kept to the film's clock: it starts where the film is, follows every seek and
 * shot change, and drops under a spoken line the way the export does. Each shot's spoken line is its own element, started at the
 * shot and moved to the same place in the line as the film's clock. Pure logic over a small audio interface, so the tests use a
 * fake element; the page passes `new Audio(src)`.
 */

export interface AudioLike {
  src: string;
  currentTime: number;
  readonly duration: number;
  volume: number;
  readonly paused: boolean;
  preload: string;
  play(): Promise<void> | void;
  pause(): void;
}
export type AudioFactory = (src: string) => AudioLike;

/** A position this far from where the film says it should be is put right. Smaller drift is not heard. */
export const DRIFT_SECONDS = 0.3;
/** The music's gain as the export has it: the level times 0.6 (film.ts joinArgs). */
export const MUSIC_GAIN = 0.6;
/** The music's gain under a spoken line: about -9 dB, close to the export's ducking (film.ts DUCKING). */
export const DUCK_GAIN = 0.35;

/** Where the music is at a film time. The music loops in the export, so it loops here. */
export function musicTimeAt(t: number, duration: number): number {
  const at = Math.max(0, t);
  if (!Number.isFinite(duration) || duration <= 0) return at;
  return at % duration;
}

interface Line { src: string; seconds: number; audio: AudioLike }

export interface SyncInput {
  /** The film's clock, in seconds. */
  t: number;
  playing: boolean;
  /** The shot the clock is in, and how far into it. */
  shot: string | null;
  local: number;
  /** True right after a seek or a jump, so the sounds are put in place even when already playing. */
  seek: boolean;
}

export class FilmSound {
  private music: AudioLike | null = null;
  private musicSrc: string | null = null;
  private level = 0;
  private lines = new Map<string, Line>();
  private shot: string | null = null;
  private ducked = false;
  /** Elements the browser refused to play (no gesture yet, or a file it cannot read). Tried again after a seek or a stop. */
  private refused = new WeakSet<AudioLike>();

  constructor(private readonly makeAudio: AudioFactory) {}

  /** The project's music and level. A new file is loaded once; the same file is kept, so play and pause never reload it. */
  setMusic(src: string | null, level: number): void {
    this.level = level;
    if (src !== this.musicSrc) {
      this.music?.pause();
      this.musicSrc = src;
      this.music = src ? this.loaded(src) : null;
    }
    this.applyVolume();
  }

  /** A shot's spoken line, as a sound of its own length. A line already loaded for the same file is kept. */
  setLine(shot: string, src: string, seconds: number): void {
    const old = this.lines.get(shot);
    if (old && old.src === src) {
      old.seconds = seconds;
      return;
    }
    old?.audio.pause();
    this.lines.set(shot, { src, seconds, audio: this.loaded(src) });
  }

  /** Forgets a shot's line: its text has changed and the sound is being made again, or the shot is gone. */
  dropLine(shot: string): void {
    this.lines.get(shot)?.audio.pause();
    this.lines.delete(shot);
  }

  hasLine(shot: string): boolean {
    return this.lines.has(shot);
  }

  /** Keeps the lines of the shots that still exist, and forgets the rest. */
  keepLines(shots: Set<string>): void {
    for (const id of [...this.lines.keys()]) if (!shots.has(id)) this.dropLine(id);
  }

  /** Puts the sounds where the film's clock says they should be. Called every frame, and at once after a seek or a jump. */
  sync({ t, playing, shot, local, seek }: SyncInput): void {
    if (seek || !playing) this.refused = new WeakSet<AudioLike>();
    const shotChanged = shot !== this.shot;
    if (shotChanged) {
      this.shot = shot;
      this.lines.forEach((l) => { if (!l.audio.paused) l.audio.pause(); });
    }
    const line = shot ? this.lines.get(shot) ?? null : null;
    const inside = !!line && local >= 0 && local < line.seconds;

    const music = this.music;
    if (music) {
      if (playing) {
        const target = musicTimeAt(t, music.duration);
        if (seek || music.paused || Math.abs(music.currentTime - target) > DRIFT_SECONDS) music.currentTime = target;
        this.start(music);
      } else {
        // Paused: a seek still moves the music, so it is in place when the film plays again.
        if (seek) music.currentTime = musicTimeAt(t, music.duration);
        if (!music.paused) music.pause();
      }
    }

    const ducked = playing && inside;
    if (ducked !== this.ducked) {
      this.ducked = ducked;
      this.applyVolume();
    }

    if (line) {
      if (playing && inside) {
        if (seek || shotChanged || line.audio.paused || Math.abs(line.audio.currentTime - local) > DRIFT_SECONDS) line.audio.currentTime = local;
        this.start(line.audio);
      } else {
        if (seek && inside) line.audio.currentTime = local;
        if (!line.audio.paused) line.audio.pause();
      }
    }
  }

  /** Stops every sound. The clock is still kept by the page. */
  stop(): void {
    this.music?.pause();
    this.lines.forEach((l) => l.audio.pause());
  }

  /** Stops the sounds and forgets them all. */
  dispose(): void {
    this.stop();
    this.lines.clear();
    this.music = null;
    this.musicSrc = null;
  }

  private loaded(src: string): AudioLike {
    const audio = this.makeAudio(src);
    audio.preload = 'auto';
    return audio;
  }

  private applyVolume(): void {
    if (!this.music) return;
    const gain = MUSIC_GAIN * (this.ducked ? DUCK_GAIN : 1) * this.level;
    this.music.volume = Math.min(1, Math.max(0, gain));
  }

  /** Starts an element that is paused. The browser flips `paused` at once, so a play is asked for once, not on every frame. */
  private start(audio: AudioLike): void {
    if (!audio.paused || this.refused.has(audio)) return;
    const asked = audio.play();
    if (asked && typeof (asked as Promise<void>).catch === 'function') {
      (asked as Promise<void>).catch(() => {
        this.refused.add(audio);
      });
    }
  }
}

import { duckGainAt, musicLevelGain, voiceGainOf } from '@/lib/costudio/mix';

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
/** The music's gain as the export has it (mix.ts): the level times MUSIC_GAIN. */
export { MUSIC_GAIN } from '@/lib/costudio/mix';
/** The music's gain under a spoken line: about -9 dB, close to the export's ducking (film.ts DUCKING). */
export const DUCK_GAIN = 0.35;

/** Where the music is at a film time. The music loops in the export, so it loops here. */
export function musicTimeAt(t: number, duration: number): number {
  const at = Math.max(0, t);
  if (!Number.isFinite(duration) || duration <= 0) return at;
  return at % duration;
}

interface Line { src: string; seconds: number; audio: AudioLike }
/** The upper end of a gain. The page may make a sound louder than its element allows (see gainAudio.ts). */
const MAX_GAIN = 4;

export interface SyncInput {
  /** The film's clock, in seconds. */
  t: number;
  playing: boolean;
  /** The line heard at the clock (playback.ts lineAt), or null when no line is heard. It may belong to an earlier shot. */
  line: { shot: string; local: number } | null;
  /** True right after a seek or a jump, so the sounds are put in place even when already playing. */
  seek: boolean;
}

export class FilmSound {
  private music: AudioLike | null = null;
  private musicSrc: string | null = null;
  private level = 0;
  /** The music's level under the voice (the export's "Music under voice"). */
  private under = 1;
  /** The voice's level (the export's voice level). Applied to every line, as the export applies it. */
  private voiceLevel = 1;
  /** The music's duck curve from the export (duck.ts), and whether one has been read. Until it is, a line ducks by DUCK_GAIN. */
  private duck: Float32Array | null = null;
  private duckKnown = false;
  /** The film's clock at the last sync: the music's gain follows it. */
  private clock = 0;
  private lines = new Map<string, Line>();
  private shot: string | null = null;
  private ducked = false;
  /** Elements the browser refused to play (no gesture yet, or a file it cannot read). Tried again after a seek or a stop. */
  private refused = new WeakSet<AudioLike>();

  constructor(private readonly makeAudio: AudioFactory) {}

  /** The project's music and level. A new file is loaded once; the same file is kept, so play and pause never reload it. */
  setMusic(src: string | null, level: number, under = 1): void {
    this.level = level;
    this.under = under;
    if (src !== this.musicSrc) {
      this.music?.pause();
      this.musicSrc = src;
      this.music = src ? this.loaded(src) : null;
    }
    this.applyVolume(this.clock, this.ducked);
  }

  /** The music's duck curve (duck.ts), or null for a film with no voice. The music is ducked by the same gains as the export. */
  setDuckCurve(curve: Float32Array | null): void {
    this.duck = curve;
    this.duckKnown = true;
    this.applyVolume(this.clock, this.ducked);
  }

  /** The voice's level, for every line. */
  setVoiceLevel(level: number): void {
    this.voiceLevel = level;
    this.lines.forEach((l) => this.applyLineVolume(l));
  }

  /** A shot's spoken line, as a sound of its own length. A line already loaded for the same file is kept. */
  setLine(shot: string, src: string, seconds: number): void {
    const old = this.lines.get(shot);
    if (old && old.src === src) {
      old.seconds = seconds;
      return;
    }
    old?.audio.pause();
    const line = { src, seconds, audio: this.loaded(src) };
    this.applyLineVolume(line);
    this.lines.set(shot, line);
  }

  /** Forgets a shot's line: its text has changed and the sound is being made again, or the shot is gone. */
  dropLine(shot: string): void {
    this.lines.get(shot)?.audio.pause();
    this.lines.delete(shot);
  }

  /** A line's length once it is made, or undefined while it is not. */
  secondsOf(shot: string): number | undefined {
    return this.lines.get(shot)?.seconds;
  }

  hasLine(shot: string): boolean {
    return this.lines.has(shot);
  }

  /** Keeps the lines of the shots that still exist, and forgets the rest. */
  keepLines(shots: Set<string>): void {
    for (const id of [...this.lines.keys()]) if (!shots.has(id)) this.dropLine(id);
  }

  /** Puts the sounds where the film's clock says they should be. Called every frame, and at once after a seek or a jump. */
  sync({ t, playing, line: heard, seek }: SyncInput): void {
    this.clock = t;
    if (seek || !playing) this.refused = new WeakSet<AudioLike>();
    const lineChanged = (heard?.shot ?? null) !== this.shot;
    if (lineChanged) {
      this.shot = heard?.shot ?? null;
      // Only a line that is not heard now is paused; a line that runs on into this shot keeps playing.
      this.lines.forEach((l, id) => { if (id !== this.shot && !l.audio.paused) l.audio.pause(); });
    }
    const line = heard ? this.lines.get(heard.shot) ?? null : null;
    const local = heard?.local ?? 0;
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

    // The music follows the clock every frame: its duck is a curve over the film, not a switch.
    this.ducked = playing && inside;
    this.applyVolume(t, this.ducked);

    if (line && heard) {
      if (playing && inside) {
        if (seek || lineChanged || line.audio.paused || Math.abs(line.audio.currentTime - local) > DRIFT_SECONDS) line.audio.currentTime = local;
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

  private applyVolume(t: number, ducked: boolean): void {
    if (!this.music) return;
    const duck = this.duckKnown ? duckGainAt(this.duck, t) : ducked ? DUCK_GAIN : 1;
    const gain = musicLevelGain(this.level) * duck * this.under;
    this.music.volume = Math.min(MAX_GAIN, Math.max(0, gain));
  }

  private applyLineVolume(line: Line): void {
    line.audio.volume = Math.min(MAX_GAIN, Math.max(0, voiceGainOf(this.voiceLevel)));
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

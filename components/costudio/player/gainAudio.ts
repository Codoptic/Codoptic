/**
 * The page's audio elements with gains above 1. An HTML audio element's volume stops at 1, but the export mixes a voice at up to
 * twice its level (Voice level is 0 to 2). So each element is routed through one gain node when the browser allows it, and its own
 * volume is kept at 1. Where the browser has no audio graph, the element's volume is used, capped at 1.
 */
import type { AudioFactory, AudioLike } from './sound';

type Ctor = typeof AudioContext;

/** One audio graph for the page, made at the first play and kept: a browser allows only a few, and a film may be opened many times. */
let context: AudioContext | null = null;

export function gainAudioFactory(): AudioFactory {
  const contextOf = (): AudioContext | null => {
    if (context) return context;
    const C: Ctor | undefined = typeof window === 'undefined' ? undefined : (window.AudioContext ?? (window as unknown as { webkitAudioContext?: Ctor }).webkitAudioContext);
    if (!C) return null;
    try {
      context = new C();
    } catch {
      context = null;
    }
    return context;
  };
  return (src) => new GainAudio(new Audio(src), contextOf);
}

class GainAudio implements AudioLike {
  private node: GainNode | null = null;
  private gain = 1;
  private routed = false;

  constructor(private readonly el: HTMLAudioElement, private readonly contextOf: () => AudioContext | null) {}

  get src(): string { return this.el.src; }
  set src(value: string) { this.el.src = value; }
  get currentTime(): number { return this.el.currentTime; }
  set currentTime(value: number) { this.el.currentTime = value; }
  get duration(): number { return this.el.duration; }
  get paused(): boolean { return this.el.paused; }
  get preload(): string { return this.el.preload; }
  set preload(value: string) { this.el.preload = value as HTMLMediaElement['preload']; }

  get volume(): number { return this.gain; }
  set volume(value: number) {
    this.gain = value;
    if (this.node) this.node.gain.value = value;
    else this.el.volume = Math.min(1, Math.max(0, value));
  }

  play(): Promise<void> | void {
    this.route();
    const c = this.contextOf();
    if (c && c.state === 'suspended') void c.resume().catch(() => undefined);
    return this.el.play();
  }

  pause(): void {
    this.el.pause();
  }

  /** Puts the element through one gain node, once. A browser that refuses it keeps the element's own volume. */
  private route(): void {
    if (this.routed) return;
    this.routed = true;
    const c = this.contextOf();
    if (!c) return;
    try {
      const source = c.createMediaElementSource(this.el);
      const node = c.createGain();
      node.gain.value = this.gain;
      source.connect(node).connect(c.destination);
      this.node = node;
      this.el.volume = 1;
    } catch {
      this.el.volume = Math.min(1, Math.max(0, this.gain));
    }
  }
}

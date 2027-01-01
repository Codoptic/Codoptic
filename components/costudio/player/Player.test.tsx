import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Plan } from '@/lib/costudio/timeline';
import { project as fixtureProject, shot as fixtureShot } from '@/lib/costudio/__tests__/fixtures';
import { Player, syncClip } from './Player';

const api = vi.hoisted(() => ({
  listenLine: vi.fn(async (): Promise<{ asset: string; seconds: number } | null> => ({ asset: 'a'.repeat(64), seconds: 2 })),
}));
vi.mock('../api', () => ({
  assetUrl: (id: string, asset: string) => `/api/costudio/${id}/assets/${asset}`,
  listenLine: api.listenLine,
  // No duck curve in these tests: the music is ducked by the fallback gain until one is read (duck.ts).
  duckCurve: vi.fn(async (): Promise<Float32Array | null> => null),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A stand-in for an audio element, recording what the page asked of it. */
class FakeAudio {
  paused = true;
  volume = 1;
  preload = '';
  duration = 120;
  currentTime = 0;
  static made: FakeAudio[] = [];
  constructor(public src: string) {
    FakeAudio.made.push(this);
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}

const spoken = vi.fn();
let box: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16) as unknown as number);
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id as unknown as ReturnType<typeof setTimeout>));
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('speechSynthesis', { cancel: vi.fn(), speak: spoken });
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} });
  FakeAudio.made = [];
  api.listenLine.mockClear();
  box = document.body.appendChild(document.createElement('div'));
  root = createRoot(box);
});
afterEach(() => {
  act(() => root.unmount());
  box.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const LINE = 'Hello there.';
function film(extra: Parameters<typeof fixtureProject>[0] = {}) {
  return fixtureProject({
    shots: [
      fixtureShot('s1', { line: LINE, seconds: 4 }),
      fixtureShot('s2', { seconds: 6, title: { text: 'Grand opening', place: 'upper' } }),
      fixtureShot('s3', { seconds: 4 }),
    ],
    ...extra,
  });
}
const plan: Plan = {
  placed: [
    { shot: 's1', start: 0, seconds: 4, overlap: 0, words: [{ text: 'Hello', start: 0.2, end: 0.9 }, { text: 'there.', start: 1, end: 1.8 }], speech: 0 },
    { shot: 's2', start: 4, seconds: 6, overlap: 0, words: [] },
    { shot: 's3', start: 10, seconds: 4, overlap: 0, words: [] },
  ],
  total: 14,
};

async function mount(p = film()) {
  await act(async () => root.render(<Player project={p} plan={plan} format="16:9" onFormat={() => undefined} selectedIndex={0} onSelectIndex={() => undefined} phone={false} />));
}
const button = (label: string) => [...box.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label) as HTMLButtonElement;
async function wait(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('the player plays the film as it is exported', () => {
  it('asks the server for each line in the film voice once its text is still, and plays that sound at its shot', async () => {
    await mount();
    await wait(900);
    expect(api.listenLine).toHaveBeenCalledWith('p1', LINE, 'Samantha');
    await act(async () => button('Play').click());
    await wait(100);
    const voice = FakeAudio.made.find((a) => a.src.endsWith('a'.repeat(64)))!;
    expect(voice).toBeTruthy();
    expect(voice.paused).toBe(false);
    expect(spoken).not.toHaveBeenCalled();
  });

  it('draws captions in the film’s box, one cue on screen, and titles on their own plate', async () => {
    await mount();
    await act(async () => button('Play').click());
    await wait(600);
    const caption = [...box.querySelectorAll('span')].find((s) => s.textContent === 'Hello there.') ?? null;
    expect(caption).not.toBeNull();
    const plate = caption!.closest('span[style]') as HTMLElement;
    const style = (el: HTMLElement) => (el.getAttribute('style') ?? '').replace(/\s/g, '');
    expect(style(plate)).toContain('rgba(17,17,17,0.72)');
    expect(style(plate)).toContain('font-weight:500');
    await act(async () => button('Next shot').click());
    await wait(50);
    const title = [...box.querySelectorAll('span')].find((s) => s.textContent === 'Grand opening') as HTMLElement | undefined;
    expect(title).toBeTruthy();
    expect(style(title!)).toContain('rgba(17,17,17,0.72)');
  });

  it('keeps the music on the film clock across pause and play, and moves it with the slider', async () => {
    await mount(film({ music: { asset: 'm'.repeat(64), title: 'Bed', level: 0.3 } }));
    await act(async () => button('Play').click());
    await wait(1000);
    await act(async () => button('Pause').click());
    const music = FakeAudio.made.find((a) => a.src.endsWith('m'.repeat(64)))!;
    const before = music.currentTime;
    expect(before).toBeGreaterThan(0.5);
    await act(async () => button('Play').click());
    await wait(50);
    expect(music.currentTime).toBeGreaterThanOrEqual(before - 0.3);
    expect(music.currentTime).toBeLessThan(before + 1);
    const slider = box.querySelector<HTMLInputElement>('input[type="range"]')!;
    await act(async () => {
      // React reads the value a range input was given through its native setter, as a browser's own move would set it.
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '7');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(10);
    expect(Math.abs(music.currentTime - 7)).toBeLessThanOrEqual(0.3);
  });

  it('shows a small move of the slider where it went, so the keys of the slider can move the playhead a tenth at a time', async () => {
    await mount(film());
    const slider = box.querySelector<HTMLInputElement>('input[aria-label="Position in the film"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(slider, '0.1');
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await wait(10);
    expect(Number(slider.value)).toBeCloseTo(0.1, 5);
  });

  it('still lowers the music under a line when the export\u2019s duck curve cannot be read', async () => {
    await mount(film({ music: { asset: 'm'.repeat(64), title: 'Bed', level: 1 } }));
    await wait(900);
    await act(async () => button('Play').click());
    await wait(300);
    const music = FakeAudio.made.find((a) => a.src.endsWith('m'.repeat(64)))!;
    expect(music.volume).toBeCloseTo(0.6 * 0.35, 3);
  });

  it('says a line with the browser voice only when its sound cannot be made, and says so quietly', async () => {
    api.listenLine.mockResolvedValueOnce(null);
    await mount();
    await wait(900);
    await act(async () => button('Play').click());
    await wait(50);
    expect(spoken).toHaveBeenCalledTimes(1);
    expect(box.textContent).toContain('uses this Mac’s voice');
  });
});

describe('a shot with a clip in the film', () => {
  it('plays the clip in the picture layer, not the still, and holds the clip still for the shot', async () => {
    const clipTake = { id: 'c1', kind: 'clip' as const, asset: 'c'.repeat(64), mime: 'video/mp4', width: 832, height: 480, seconds: 5, by: 'local:fastwan2.2-ti2v-5b', prompt: 'picture of s1\n', costCents: 0, at: 9 };
    const stillTake = { id: 't1', kind: 'still' as const, asset: 's'.repeat(64), mime: 'image/png', width: 1920, height: 1080, by: 'local:zimage', prompt: 'picture of s1', costCents: 0, at: 1 };
    await mount(film({ shots: [fixtureShot('s1', { line: '', seconds: 4, takes: [stillTake, clipTake], still: 't1', clip: 'c1' }), fixtureShot('s2', { seconds: 6 }), fixtureShot('s3', { seconds: 4 })] }));
    const videos = [...box.querySelectorAll<HTMLVideoElement>('video')];
    expect(videos.length).toBe(2);
    const shown = videos.find((v) => v.style.display === 'block')!;
    expect(shown).toBeDefined();
    expect(shown.getAttribute('src') ?? shown.src).toContain('/assets/' + 'c'.repeat(64));
    expect(shown.muted).toBe(true);
    const layer = shown.parentElement as HTMLElement;
    // The still waits behind the clip until it has loaded.
    expect(layer.style.backgroundImage).toContain('s'.repeat(64));
    expect(layer.style.transform).not.toMatch(/scale|translate/);
  });

  it('stops the clip when the film is paused', async () => {
    const clipTake = { id: 'c1', kind: 'clip' as const, asset: 'c'.repeat(64), mime: 'video/mp4', width: 832, height: 480, seconds: 5, by: 'local:x', prompt: 'p\n', costCents: 0, at: 9 };
    await mount(film({ shots: [fixtureShot('s1', { line: '', seconds: 4, takes: [clipTake], clip: 'c1' })] }));
    const pause = vi.fn();
    for (const v of box.querySelectorAll('video')) v.pause = pause;
    const press = (name: string) => act(async () => [...box.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === name)!.click());
    await press('Play');
    pause.mockClear();
    await press('Pause');
    expect(pause).toHaveBeenCalled();
  });

  it('stays on the last frame when the shot is longer than its clip, without asking for a later time again and again', () => {
    const asked: number[] = [];
    let at = 0;
    const v = { duration: 2, paused: true, ended: true, play: vi.fn(), pause: vi.fn(), get currentTime() { return at; }, set currentTime(t: number) { asked.push(t); at = t; } } as unknown as HTMLVideoElement;
    for (const local of [3, 3.1, 3.2, 5]) syncClip(v, local, true, false);
    expect(asked).toEqual([1.95]);
    expect(v.play).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const listenLine = vi.fn();
vi.mock('../api', () => ({ listenLine: (...a: unknown[]) => listenLine(...a), assetUrl: (f: string, a: string) => `/${f}/${a}` }));

const plays: FakeAudio[] = [];
class FakeAudio {
  paused = true;
  constructor(public src: string) {
    plays.push(this);
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  addEventListener() {}
}
vi.stubGlobal('Audio', FakeAudio);

import { hearLine, HEAR_MAX_SECONDS, stopHearing } from './hear';

beforeEach(() => {
  vi.useFakeTimers();
  plays.length = 0;
  listenLine.mockReset();
  listenLine.mockImplementation(async (_f: string, text: string) => ({ asset: `a-${text}`, seconds: 12 }));
});
afterEach(() => {
  stopHearing();
  vi.useRealTimers();
});

it('plays the line in the shot voice, and stops it after at most ten seconds', async () => {
  const done = vi.fn();
  const r = await hearLine('f1', 'A long line', 'Alex', done);
  expect(r).toEqual({ ok: true });
  expect(listenLine).toHaveBeenCalledWith('f1', 'A long line', 'Alex');
  expect(plays[0]!.paused).toBe(false);
  vi.advanceTimersByTime(HEAR_MAX_SECONDS * 1000);
  expect(plays[0]!.paused).toBe(true);
  expect(done).toHaveBeenCalledTimes(1);
});

it('a new line stops the one that is playing', async () => {
  await hearLine('f1', 'First', null);
  await hearLine('f1', 'Second', null);
  expect(plays[0]!.paused).toBe(true);
  expect(plays[1]!.paused).toBe(false);
});

it('a line that a newer press overtakes does not play', async () => {
  let release: (v: unknown) => void = () => {};
  listenLine.mockImplementationOnce(() => new Promise((res) => (release = res)));
  const slow = hearLine('f1', 'Slow', null);
  await hearLine('f1', 'Quick', null);
  release({ asset: 'late', seconds: 2 });
  expect(await slow).toEqual({ ok: false, stale: true });
  expect(plays.map((p) => p.src)).toEqual(['/f1/a-Quick']);
});

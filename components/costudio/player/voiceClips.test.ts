import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { VoiceClips, type ClipResult } from './voiceClips';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('voice clips', () => {
  it('makes no sound for each keystroke: only the line that has been still is spoken', async () => {
    const listen = vi.fn(async (text: string): Promise<ClipResult> => ({ asset: `a-${text.length}`, seconds: 2 }));
    const clips = new VoiceClips({ listen, quietMs: 800 });
    clips.request('s1', 'H');
    clips.request('s1', 'He');
    clips.request('s1', 'Hello there');
    await vi.advanceTimersByTimeAsync(500);
    clips.request('s1', 'Hello there.');
    await vi.advanceTimersByTimeAsync(700);
    expect(listen).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    await flush();
    expect(listen).toHaveBeenCalledTimes(1);
    expect(listen).toHaveBeenCalledWith('Hello there.');
    expect(clips.status('s1')).toBe('ready');
    expect(clips.result('s1')).toEqual({ asset: 'a-12', seconds: 2 });
  });

  it('makes a new sound for a changed line and drops the old one while it is made', async () => {
    const changes: string[] = [];
    const listen = vi.fn(async (text: string): Promise<ClipResult> => ({ asset: text, seconds: 1 }));
    const clips = new VoiceClips({ listen, quietMs: 100, onChange: (_s, status) => changes.push(status) });
    clips.request('s1', 'One.');
    await vi.advanceTimersByTimeAsync(150);
    await flush();
    expect(clips.result('s1')?.asset).toBe('One.');
    clips.request('s1', 'Two.');
    expect(clips.status('s1')).toBe('waiting');
    expect(clips.result('s1')).toBeNull();
    await vi.advanceTimersByTimeAsync(150);
    await flush();
    expect(clips.result('s1')?.asset).toBe('Two.');
    expect(changes).toContain('loading');
  });

  it('marks a line failed when its sound cannot be made, and does not retry it by itself', async () => {
    const listen = vi.fn(async (): Promise<ClipResult | null> => null);
    const clips = new VoiceClips({ listen, quietMs: 50 });
    clips.request('s1', 'Hello.');
    await vi.advanceTimersByTimeAsync(60);
    await flush();
    expect(clips.status('s1')).toBe('failed');
    expect(clips.result('s1')).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it('treats a sound that throws as failed, and makes at most two at a time', async () => {
    let active = 0;
    let most = 0;
    const listen = vi.fn(async (text: string): Promise<ClipResult | null> => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((r) => setTimeout(r, 10));
      active -= 1;
      if (text === 'bad') throw new Error('no voice');
      return { asset: text, seconds: 1 };
    });
    const clips = new VoiceClips({ listen, quietMs: 10, concurrency: 2 });
    clips.request('a', 'one');
    clips.request('b', 'two');
    clips.request('c', 'bad');
    await vi.advanceTimersByTimeAsync(50);
    await vi.advanceTimersByTimeAsync(50);
    await flush();
    expect(most).toBe(2);
    expect(clips.status('c')).toBe('failed');
    expect(clips.status('a')).toBe('ready');
  });

  it('makes a new sound when the voice or its speed changes, and keeps the one that is there otherwise', async () => {
    const listen = vi.fn(async (text: string): Promise<ClipResult> => ({ asset: text, seconds: 1 }));
    const clips = new VoiceClips({ listen, quietMs: 10 });
    clips.request('s1', 'Same words.', 'Karen|180');
    await vi.advanceTimersByTimeAsync(20);
    await flush();
    clips.request('s1', 'Same words.', 'Karen|180');
    await vi.advanceTimersByTimeAsync(20);
    expect(listen).toHaveBeenCalledTimes(1);
    clips.request('s1', 'Same words.', 'Karen|200');
    await vi.advanceTimersByTimeAsync(20);
    await flush();
    expect(listen).toHaveBeenCalledTimes(2);
    expect(clips.status('s1')).toBe('ready');
  });

  it('forgets the lines of shots that were removed, and an empty line has no sound', async () => {
    const listen = vi.fn(async (text: string): Promise<ClipResult> => ({ asset: text, seconds: 1 }));
    const clips = new VoiceClips({ listen, quietMs: 10 });
    clips.request('gone', 'Bye.');
    clips.request('kept', 'Hi.');
    clips.keep(new Set(['kept']));
    clips.request('kept', '   ');
    expect(clips.status('gone')).toBe('none');
    expect(clips.status('kept')).toBe('none');
    await vi.advanceTimersByTimeAsync(100);
    expect(listen).not.toHaveBeenCalled();
  });

  it('does not keep the old voice when the voice changes while its sound is being made', async () => {
    const done: Array<(r: ClipResult) => void> = [];
    const clips = new VoiceClips({ listen: () => new Promise<ClipResult>((resolve) => done.push(resolve)), quietMs: 100 });
    clips.request('s1', 'Hello.', 'Samantha|170');
    await vi.advanceTimersByTimeAsync(150);
    clips.request('s1', 'Hello.', 'Daniel|170');
    await vi.advanceTimersByTimeAsync(150);
    done[0]!({ asset: 'samantha', seconds: 1 });
    await flush();
    expect(clips.result('s1')).toBeNull();
    done[1]!({ asset: 'daniel', seconds: 1 });
    await flush();
    expect(clips.result('s1')?.asset).toBe('daniel');
  });
});

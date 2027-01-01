/**
 * Point 6 of the proof: a trim keeps its start, a split's second half starts where the first ended, a split of the last shot keeps
 * the whole line when its second half is deleted, and a silent film exports (COSTUDIO_MEASURE=1 for the export).
 */
import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { apply } from '../ops';
import { place, type Spoken } from '../timeline';
import { ffmpegPath, ffprobePath } from '../exec';
import { renderFilm } from '../film';
import { project, shot } from './fixtures';
import type { Take } from '../types';

const run = promisify(execFile);
const clip = (id: string, seconds: number): Take => ({ id, kind: 'clip', asset: `asset-${id}`, mime: 'video/mp4', width: 1280, height: 720, seconds, trimFrom: 0, by: 'upload', prompt: 'a window', costCents: 0, at: 1 });
const ids = () => {
  let n = 0;
  return () => `n${++n}`;
};

describe('point 6: trims, splits and a silent film', () => {
  it('a trim from 3 s to 5 s starts the clip at 3 s and keeps a 2 s shot', () => {
    const film = project({ shots: [shot('s1', { seconds: 10, takes: [clip('c1', 10)], clip: 'c1', picture: 'a window' })] });
    const r = apply(film, [{ op: 'trim_shot', id: 's1', from: 3, to: 5 }], { newId: ids() });
    expect(r.ok).toBe(true);
    const s = (r as { project: typeof film }).project.shots[0]!;
    expect(s.seconds).toBe(2);
    expect(s.takes.find((t) => t.id === 'c1')!.trimFrom).toBe(3);
  });

  it('the second half of a split starts where the first ended, in the clip and on the film clock', () => {
    const film = project({ shots: [shot('s1', { seconds: 5, takes: [clip('c1', 10)], clip: 'c1' }), shot('s2', { seconds: 2 })] });
    const r = apply(film, [{ op: 'split_shot', id: 's1', at: 2 }], { newId: ids() });
    expect(r.ok, r.ok ? '' : r.error).toBe(true);
    const next = (r as { project: typeof film }).project;
    const second = next.shots[1]!;
    expect(second.takes.find((t) => t.id === second.clip)!.trimFrom).toBe(2);
    const plan = place(next, {});
    const first = plan.placed.find((p) => p.shot === 's1')!;
    const half = plan.placed.find((p) => p.shot === second.id)!;
    expect(half.start).toBeCloseTo(first.start + first.seconds, 6);
  });

  it('a split of the last shot with a line keeps the whole line when its second half is deleted', () => {
    const spoken: Spoken = { s1: { seconds: 7.5, words: [{ text: 'Fresh', start: 0, end: 0.5 }] } } as Spoken;
    const film = project({ shots: [shot('s1', { seconds: 5, line: 'Fresh bread every morning at the corner shop', takes: [clip('c1', 10)], clip: 'c1' })] });
    const split = apply(film, [{ op: 'split_shot', id: 's1', at: 2 }], { newId: ids(), spoken });
    expect(split.ok, split.ok ? '' : split.error).toBe(true);
    const afterSplit = (split as { project: typeof film }).project;
    const secondId = afterSplit.shots[1]!.id;
    const removed = apply(afterSplit, [{ op: 'remove_shot', id: secondId }], { newId: ids(), spoken });
    expect(removed.ok, removed.ok ? '' : removed.error).toBe(true);
    const left = (removed as { project: typeof film }).project;
    expect(left.shots.length).toBe(1);
    expect(left.shots[0]!.line).toBe('Fresh bread every morning at the corner shop');
    const plan = place(left, spoken);
    expect(plan.placed[0]!.seconds).toBeGreaterThanOrEqual(7.5 - 1e-6);
  });
});

const GATE = process.env.COSTUDIO_MEASURE === '1';
describe.skipIf(!GATE)('a silent film exports (measured)', () => {
  it('a silent 2 s film with no line, no voice and no music exports as 2 s of picture and sound', async () => {
    const dir = path.join(os.tmpdir(), `v9-silent-${process.pid}`);
    await fs.mkdir(dir, { recursive: true });
    try {
      const still = path.join(dir, 'still.png');
      await run(ffmpegPath(), ['-hide_banner', '-y', '-f', 'lavfi', '-i', 'color=c=0x336699:s=1280x720', '-frames:v', '1', still]);
      const take: Take = { id: 't1', kind: 'still', asset: 'still', mime: 'image/png', width: 1280, height: 720, by: 'upload', prompt: 'a window', costCents: 0, at: 1 };
      const film = project({ id: 'silent1', voice: { on: false, name: 'Samantha', rate: 170, level: 1 } as never, shots: [shot('s1', { seconds: 2, line: '', takes: [take], still: 't1', picture: 'a window' })] });
      const result = await renderFilm({ project: film, format: '16:9', draft: true, assetPath: (h) => (h === 'still' ? still : null), workDir: path.join(dir, 'work') }, { normalise: false } as never);
      const out = (await run(ffprobePath(), ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'csv=p=0', result.file])).stdout;
      const duration = Number(out.split('\n').find((line) => /^\d/.test(line)));
      expect(Math.abs(duration - 2)).toBeLessThan(0.1);
      expect(out).toContain('audio');
      expect(out).toContain('video');
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 300_000);
});

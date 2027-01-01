// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { listCases, saveCase } from '../caseStore';

/** A small seeded generator, so every trial can be replayed from its number. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

describe('random trials of saves from several windows', () => {
  it('in 120 seeded mixes, every distinct input is kept exactly once and no save is lost', async () => {
    const failures: string[] = [];
    for (let trial = 0; trial < 120; trial += 1) {
      const random = seeded(trial + 1);
      const project = await mkdtemp(path.join(os.tmpdir(), `cs-trial-${trial}-`));
      try {
        const pool = Array.from({ length: 5 }, (_, index) => `Question ${index}`);
        const saves = Array.from({ length: 4 + Math.floor(random() * 8) }, () => pool[Math.floor(random() * pool.length)]!);
        // Some windows save at once, some one after another, as the random mix says.
        const results = [];
        let index = 0;
        while (index < saves.length) {
          const wave = 1 + Math.floor(random() * 3);
          const batch = saves.slice(index, index + wave);
          results.push(...(await Promise.all(batch.map((input) => saveCase(project, 'skill:trial', { input, expected: 'ok' })))));
          index += wave;
        }
        const kept = (await listCases(project, 'skill:trial')).cases.map((item) => item.input).sort();
        const expected = [...new Set(saves)].sort();
        const accepted = results.filter((result) => result.ok).length;
        if (JSON.stringify(kept) !== JSON.stringify(expected) || accepted !== expected.length) {
          failures.push(`trial ${trial}: kept ${kept.length}, distinct ${expected.length}, accepted ${accepted}`);
        }
      } finally {
        await rm(project, { recursive: true, force: true });
      }
    }
    expect(failures).toEqual([]);
  }, 120_000);
});

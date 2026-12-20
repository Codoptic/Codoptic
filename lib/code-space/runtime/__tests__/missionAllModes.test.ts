import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { missionFor } from '../run/shared';

// QA H1: the whole-mission limits are the user's decision, and they cover every message of the mission. Only code mode
// passed the mission to the loop, so plan and ask runs spent money the limits never saw.

describe('missionFor', () => {
  it('names the session as the mission and carries the turn limit and the env limits', () => {
    const saved = process.env.CODE_SPACE_MAX_MISSION_USD;
    process.env.CODE_SPACE_MAX_MISSION_USD = '12';
    try {
      const mission = missionFor({ sessionId: 'sess-1' }, '/work/repo', 30);
      expect(mission).toEqual({ projectRoot: '/work/repo', missionId: 'sess-1', limits: expect.objectContaining({ turnsMax: 30, spendMaxUsd: 12 }) });
    } finally {
      if (saved === undefined) delete process.env.CODE_SPACE_MAX_MISSION_USD;
      else process.env.CODE_SPACE_MAX_MISSION_USD = saved;
    }
  });

  it('has no mission for a request without a session', () => {
    expect(missionFor({}, '/work/repo', 30)).toBeUndefined();
  });
});

describe('every mode passes the mission to its loop', () => {
  for (const mode of ['codeMode', 'planMode', 'askMode']) {
    it(`${mode} sets mission on the loop options`, () => {
      const source = readFileSync(path.join(process.cwd(), 'lib/code-space/runtime/run', `${mode}.ts`), 'utf8');
      expect(source).toMatch(/mission:\s*missionFor\(/);
    });
  }
});

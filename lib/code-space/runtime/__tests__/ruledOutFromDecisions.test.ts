import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { recordDecision } from '../tools/missionTools';
import { formatMissionBlock, loadMission } from '../missionStore';
import type { CodeAgentContext } from '../tools/context';

// W1 point 6: an approach turned down is written as "Rejected: <approach> because <reason>" (record_decision asks for that form). It is
// kept with its reason, and the mission block lists it, so a later round does not go back to it.

const saved = process.env.CODOPTIC_STATE_DIR;
let root: string;
let stateDir: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'ruled-out-root-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'ruled-out-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});

afterEach(async () => {
  if (saved === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = saved;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const decide = (text: string, kind = 'decision') => recordDecision({ id: 'd', name: 'record_decision', input: { kind, text } } as never, { root, sessionId: 'sess-ruled' } as unknown as CodeAgentContext);

describe('approaches ruled out', () => {
  it('keeps "Rejected: X because Y" with its reason, and the block lists it', async () => {
    await decide('Rejected: a regex for nested quotes because it cannot match nested quotes');
    await decide('Use the existing parser');
    const mission = (await loadMission(root, 'sess-ruled'))!;
    expect(mission.ruledOut).toEqual([{ approach: 'a regex for nested quotes', reason: 'it cannot match nested quotes' }]);
    expect(mission.decisions).toContain('Use the existing parser');
    const block = formatMissionBlock(mission);
    expect(block).toMatch(/Ruled out[^\n]*\n- a regex for nested quotes: it cannot match nested quotes/);
  });

  it('keeps one entry per approach, with the latest reason', async () => {
    await decide('Rejected: a cache in memory because it is lost on restart');
    await decide('Rejected: a cache in memory because the memory is too small');
    const mission = (await loadMission(root, 'sess-ruled'))!;
    expect(mission.ruledOut).toEqual([{ approach: 'a cache in memory', reason: 'the memory is too small' }]);
  });

  it('does not treat an open question as a ruled-out approach', async () => {
    await decide('Rejected: something because nothing', 'open_question');
    const mission = (await loadMission(root, 'sess-ruled'))!;
    expect(mission.ruledOut ?? []).toEqual([]);
  });
});

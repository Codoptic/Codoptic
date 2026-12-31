import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolExecutor } from '../toolExecutor';
import type { CodeAgentContext } from '../tools/context';
import { formatMissionBlock, loadMission } from '../missionStore';
import { codeModeToolSpecs } from '../tools/specs';

// An approach the agent turned down is written down, so a compaction does not lose why it was dropped and the agent tries it again.

const stateBefore = process.env.CODOPTIC_STATE_DIR;
let root: string;
let stateDir: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-rejected-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'rejected-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});

afterEach(async () => {
  if (stateBefore === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = stateBefore;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

const ctx = () => ({ root, sessionId: 'sess-rejected', runId: 'run-rejected', autonomy: 'auto_safe_tools', emit: () => undefined, emitRuntime: async () => undefined }) as unknown as CodeAgentContext;

describe('rejected approaches', () => {
  it('the record_decision description asks for each rejected approach, with the reason', () => {
    const spec = codeModeToolSpecs().find((item) => item.name === 'record_decision');
    expect(spec?.description).toContain('Rejected: <approach> because <reason>');
  });

  it('a rejected approach written as a decision stays in the mission record that a compaction reads back', async () => {
    const text = 'Rejected: a regex parser because it breaks on nested brackets.';
    await new ToolExecutor().execute({ id: 'd2', name: 'record_decision', input: { kind: 'decision', text } }, ctx());
    const mission = (await loadMission(root, 'sess-rejected'))!;
    expect(mission.decisions).toContain(text);
    expect(formatMissionBlock(mission)).toContain(text);
  });
});

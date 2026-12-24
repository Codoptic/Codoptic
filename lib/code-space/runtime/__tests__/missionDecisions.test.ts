import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ToolExecutor } from '../toolExecutor';
import type { CodeAgentContext } from '../tools/context';
import { formatMissionBlock, loadMission, missionFile, missionLimitsFromEnv, renderMissionSummary, updateMission } from '../missionStore';
import { codeModeToolSpecs } from '../tools/specs';

const stateBefore = process.env.CODOPTIC_STATE_DIR;
let root: string;
let stateDir: string;

beforeEach(async () => {
  root = await mkdtemp(path.join(process.cwd(), '.tmp-mission-decisions-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'mission-decisions-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});

afterEach(async () => {
  if (stateBefore === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = stateBefore;
  await rm(root, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function ctx(overrides: Partial<CodeAgentContext> = {}): CodeAgentContext {
  return { root, sessionId: 'sess-1', runId: 'run-1', autonomy: 'auto_safe_tools', emit: () => undefined, emitRuntime: async () => undefined, ...overrides } as unknown as CodeAgentContext;
}

const call = (input: Record<string, unknown>) => ({ id: 'd1', name: 'record_decision', input });

describe('record_decision', () => {
  it('is offered with the core tools, so a long run can use it without loading anything', () => {
    expect(codeModeToolSpecs().map((spec) => spec.name)).toContain('record_decision');
  });

  it('writes a decision and an open question to the mission record, and resolving removes the question', async () => {
    const executor = new ToolExecutor();
    await executor.execute(call({ kind: 'decision', text: 'Use the existing tokenizer.' }), ctx());
    await executor.execute(call({ kind: 'open_question', text: 'Which schema version does the client send?' }), ctx());
    let mission = (await loadMission(root, 'sess-1'))!;
    expect(mission.decisions).toContain('Use the existing tokenizer.');
    expect(mission.openQuestions).toEqual(['Which schema version does the client send?']);
    const resolved = await executor.execute(call({ kind: 'resolved', text: 'schema version' }), ctx());
    expect(resolved.content).toMatch(/Resolved 1/);
    mission = (await loadMission(root, 'sess-1'))!;
    expect(mission.openQuestions).toEqual([]);
  });

  it('does not write in a read-only mode, and says so', async () => {
    const result = await new ToolExecutor().execute(call({ kind: 'decision', text: 'Use X.' }), ctx({ permissionMode: 'plan' } as Partial<CodeAgentContext>));
    expect(result.content).toMatch(/not available in plan/i);
    expect(await loadMission(root, 'sess-1')).toBeNull();
  });

  it('refuses empty text, an unknown kind, and a run with no session to hold a mission', async () => {
    const executor = new ToolExecutor();
    expect((await executor.execute(call({ kind: 'decision', text: '  ' }), ctx())).isError).toBe(true);
    expect((await executor.execute(call({ kind: 'plan', text: 'x' }), ctx())).isError).toBe(true);
    expect((await executor.execute(call({ kind: 'decision', text: 'x' }), ctx({ sessionId: undefined } as Partial<CodeAgentContext>))).isError).toBe(true);
  });

  it('clips a long entry and keeps the list bounded', async () => {
    await new ToolExecutor().execute(call({ kind: 'decision', text: 'x'.repeat(5_000) }), ctx());
    const mission = (await loadMission(root, 'sess-1'))!;
    expect(mission.decisions[0]!.length).toBeLessThanOrEqual(1_000);
  });
});

describe('the block the model re-reads', () => {
  it('lists open questions, so one recorded before a compaction is not forgotten', async () => {
    const mission = await updateMission(root, 'sess-1', (m) => { m.openQuestions.push('QUESTION-MARK which schema?'); });
    const block = formatMissionBlock(mission);
    expect(block).toContain('QUESTION-MARK which schema?');
    expect(block).toContain('record_decision');
  });
});

describe('the generated summary', () => {
  it('is written next to mission.json, is a view only, and is never read back', async () => {
    await updateMission(root, 'sess-1', (mission) => {
      mission.goal = 'GOAL-MARK';
      mission.decisions.push('DECISION-MARK');
      mission.openQuestions.push('QUESTION-MARK');
    });
    const summaryPath = path.join(path.dirname(missionFile(root, 'sess-1')), 'SUMMARY.md');
    const text = await readFile(summaryPath, 'utf8');
    expect(text).toContain('Generated from mission.json');
    expect(text).toContain('GOAL-MARK');
    expect(text).toContain('DECISION-MARK');
    expect(text).toContain('QUESTION-MARK');
    // Editing the view changes nothing: the record is the only source.
    await writeFile(summaryPath, '# edited by hand\nDECISION-FORGED', 'utf8');
    expect((await loadMission(root, 'sess-1'))!.decisions).toEqual(['DECISION-MARK']);
    await updateMission(root, 'sess-1', (mission) => { mission.directions.push('next'); });
    expect(await readFile(summaryPath, 'utf8')).not.toContain('DECISION-FORGED');
  });

  it('renders the budget with limits when given', () => {
    const text = renderMissionSummary({ version: 1, id: 'm', goal: 'g', acceptance: [], decisions: [], directions: [], rejections: [], blockers: [], openQuestions: [], budget: { turnsUsed: 3, spendUsd: 1.5, wallMsUsed: 120_000 }, updatedAt: 0, seq: 1 });
    expect(text).toMatch(/turns 3/);
    expect(text).toMatch(/\$1\.50/);
    expect(text).toMatch(/2 min/);
  });
});

describe('whole-mission limits from the environment', () => {
  it('defaults to generous limits, reads overrides, and treats 0 as off', () => {
    const week = 7 * 24 * 60 * 60 * 1000;
    expect(missionLimitsFromEnv({})).toEqual({ spendMaxUsd: 40, wallMsMax: week, tokensMax: 60_000_000 });
    expect(missionLimitsFromEnv({ CODE_SPACE_MAX_MISSION_USD: '5', CODE_SPACE_MAX_MISSION_MS: '3600000', CODE_SPACE_MAX_MISSION_TOKENS: '9000' })).toEqual({ spendMaxUsd: 5, wallMsMax: 3_600_000, tokensMax: 9000 });
    expect(missionLimitsFromEnv({ CODE_SPACE_MAX_MISSION_USD: '0', CODE_SPACE_MAX_MISSION_MS: '0', CODE_SPACE_MAX_MISSION_TOKENS: '0' })).toEqual({});
    expect(missionLimitsFromEnv({ CODE_SPACE_MAX_MISSION_USD: 'nope' })).toEqual({ spendMaxUsd: 40, wallMsMax: week, tokensMax: 60_000_000 });
    // A free model has no token limit unless one is set.
    expect(missionLimitsFromEnv({}, true)).toEqual({ spendMaxUsd: 40, wallMsMax: week });
    expect(missionLimitsFromEnv({ CODE_SPACE_MAX_MISSION_TOKENS: '9000' }, true).tokensMax).toBe(9000);
  });
});

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { loadMission, missionFile, updateMission } from '../missionStore';
import { SpendMeter } from '../spendMeter';

// Long-horizon audit, group A leftovers: the mission's spend and wall-clock are recorded and enforced across messages
// (a second message does not reset them), and a run marked failed at boot resumes from the mission record.

vi.mock('@/lib/agent/providers', () => {
  const chatTurnWithTools = vi.fn();
  return {
    chatTurnWithTools,
    chatTurnWithToolsStream: async function* (...args: unknown[]) {
      const turn = await chatTurnWithTools(...args);
      if (turn.text) yield { type: 'text_delta', delta: turn.text };
      yield { type: 'final', turn };
    },
  };
});

const mockedTurn = vi.mocked(chatTurnWithTools);
const stateBefore = process.env.CODOPTIC_STATE_DIR;
let tmpDir: string;
let stateDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-mission-budget-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'mission-budget-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  mockedTurn.mockReset();
});

afterEach(async () => {
  if (stateBefore === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = stateBefore;
  await rm(tmpDir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

const DONE = turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] });

function makeContext(sessionId: string): CodeAgentContext {
  return {
    root: tmpDir,
    runId: `run-${sessionId}`,
    projectId: 'proj-1',
    sessionId,
    autonomy: 'auto_safe_tools',
    emit: () => undefined,
    emitRuntime: async () => undefined,
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

/** A model turn that reports one million input tokens, which the $10-per-million meter bills as $10. */
const expensive = (extra: Partial<AssistantTurn> = {}) => turn({ usage: { promptTokens: 1_000_000, completionTokens: 0 }, ...extra });
const meter = () => new SpendMeter({}, { inputUsdPerM: 10, outputUsdPerM: 10 });

async function runMessage(sessionId: string, limits: { spendMaxUsd?: number; wallMsMax?: number; tokensMax?: number }, spend = meter()) {
  const loop = new CodeAgentLoop();
  loop.seed('system', 'Task: build the thing');
  const result = await loop.run(makeContext(sessionId), {
    session: { id: 'openai', model: 'test', apiKey: '' },
    budget: new ToolBudget(40, 60),
    task: 'build the thing',
    spend,
    mission: { projectRoot: tmpDir, missionId: sessionId, limits },
  });
  return result;
}

describe('whole-mission spend and wall clock', () => {
  it('records both on the mission, and a second message does not reset them', async () => {
    mockedTurn.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 40));
      return expensive({ stopReason: 'end_turn', toolCalls: DONE.toolCalls });
    });
    const firstMeter = meter();
    await runMessage('sess-a', { spendMaxUsd: 1000 }, firstMeter);
    const first = (await loadMission(tmpDir, 'sess-a'))!.budget;
    expect(firstMeter.usd()).toBeGreaterThanOrEqual(10);
    expect(first.spendUsd).toBeCloseTo(firstMeter.usd(), 5);
    expect(first.wallMsUsed).toBeGreaterThanOrEqual(35);

    mockedTurn.mockClear();
    const secondMeter = meter();
    await runMessage('sess-a', { spendMaxUsd: 1000 }, secondMeter);
    const second = (await loadMission(tmpDir, 'sess-a'))!.budget;
    expect(second.spendUsd).toBeCloseTo(firstMeter.usd() + secondMeter.usd(), 5);
    expect(second.wallMsUsed).toBeGreaterThan(first.wallMsUsed);
  });

  it('stops a later message once the whole mission has spent its limit, which a fresh mission would not', async () => {
    await updateMission(tmpDir, 'sess-b', (mission) => { mission.budget.spendUsd = 12; });
    let calls = 0;
    mockedTurn.mockImplementation(async () => {
      calls += 1;
      return calls === 1 ? expensive({ text: 'reading', toolCalls: [{ id: 'g', name: 'list_files', input: { path: '.' } }] }) : DONE;
    });
    // 12 already spent in earlier messages + this message's first turn ($10) is past the $15 mission limit.
    const stopped = await runMessage('sess-b', { spendMaxUsd: 15 });
    expect(stopped.stopReason).toBe('spend_exhausted');
    expect(stopped.summary).toMatch(/mission/i);
    expect(calls).toBe(1);

    calls = 0;
    const fresh = await runMessage('sess-fresh', { spendMaxUsd: 15 });
    expect(fresh.stopReason).not.toBe('spend_exhausted');
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it('stops before the first model call when the mission already used its wall-clock limit', async () => {
    await updateMission(tmpDir, 'sess-c', (mission) => { mission.budget.wallMsUsed = 5_000; });
    mockedTurn.mockImplementation(async () => DONE);
    const result = await runMessage('sess-c', { wallMsMax: 1_000 });
    expect(result.stopReason).toBe('spend_exhausted');
    expect(result.summary).toMatch(/mission.*time|time.*mission/i);
    expect(mockedTurn).not.toHaveBeenCalled();
  });
});

describe('the whole-mission token ceiling counts for every provider (search F8)', () => {
  // A gateway or self-hosted model records $0, so the dollar limit never trips. Tokens count the same for all of them.
  const free = () => new SpendMeter({}, { inputUsdPerM: 0, outputUsdPerM: 0 });

  it('records tokens on the mission and carries them into the next message', async () => {
    mockedTurn.mockImplementation(async () => expensive({ stopReason: 'end_turn', toolCalls: DONE.toolCalls }));
    const first = free();
    await runMessage('sess-t1', { tokensMax: 100_000_000 }, first);
    expect(first.tokens()).toBeGreaterThanOrEqual(1_000_000);
    expect((await loadMission(tmpDir, 'sess-t1'))!.budget.tokensUsed).toBe(first.tokens());
    const second = free();
    await runMessage('sess-t1', { tokensMax: 100_000_000 }, second);
    expect((await loadMission(tmpDir, 'sess-t1'))!.budget.tokensUsed).toBe(first.tokens() + second.tokens());
  });

  it('stops a later message once the whole mission has used its tokens, with $0 spent', async () => {
    await updateMission(tmpDir, 'sess-t2', (mission) => { mission.budget.tokensUsed = 4_500_000; });
    let calls = 0;
    mockedTurn.mockImplementation(async () => {
      calls += 1;
      return calls === 1 ? expensive({ text: 'reading', toolCalls: [{ id: 'g', name: 'list_files', input: { path: '.' } }] }) : DONE;
    });
    const stopped = await runMessage('sess-t2', { tokensMax: 5_000_000 }, free());
    expect(stopped.stopReason).toBe('spend_exhausted');
    expect(stopped.summary).toMatch(/mission token/i);
    expect(stopped.summary).toMatch(/CODE_SPACE_MAX_MISSION_TOKENS/);
    expect(calls).toBe(1);
  });

  it('is off when the limit is not given, and reads one from the environment', async () => {
    const { missionLimitsFromEnv } = await import('../missionStore');
    expect(missionLimitsFromEnv({}).tokensMax).toBeUndefined();
    expect(missionLimitsFromEnv({ CODE_SPACE_MAX_MISSION_TOKENS: '1234' }).tokensMax).toBe(1234);
    expect(missionLimitsFromEnv({ CODE_SPACE_MAX_MISSION_TOKENS: '0' }).tokensMax).toBeUndefined();
    mockedTurn.mockImplementation(async () => DONE);
    const result = await runMessage('sess-t3', {}, free());
    expect(result.stopReason).not.toBe('spend_exhausted');
  });
});

describe('resume after the server restarted', () => {
  it('a run the restart cut off is continued by the next message from the mission record', async () => {
    await updateMission(tmpDir, 'sess-d', (mission) => {
      mission.goal = 'GOAL-MARK-4 migrate the parser';
      mission.decisions.push('DECISION-MARK-8 keep the old tokenizer');
    });
    let firstRequest: ChatMessage[] = [];
    mockedTurn.mockImplementation(async (_session, messages) => {
      if (!firstRequest.length) firstRequest = messages.map((message) => ({ ...message }));
      return DONE;
    });
    const loop = new CodeAgentLoop();
    // The saved thread from before the restart: a system contract, the brief, an answer and a follow-up.
    loop.importThread([
      { role: 'system', content: 'system contract' },
      { role: 'user', content: 'Task: migrate the parser' },
      { role: 'assistant', content: 'Started.' },
      { role: 'user', content: 'continue please' },
    ]);
    await loop.run(makeContext('sess-d'), {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(40, 60),
      task: 'continue please',
      mission: { projectRoot: tmpDir, missionId: 'sess-d' },
    });
    const block = firstRequest.find((message) => message.content.startsWith('Mission state (durable record'));
    expect(block?.content).toContain('GOAL-MARK-4');
    expect(block?.content).toContain('DECISION-MARK-8');
  });
});

describe('the spend cap fails closed (QA H2)', () => {
  it('refuses to run, and never starts from $0, when the mission record cannot be read', async () => {
    await updateMission(tmpDir, 'sess-d', (mission) => { mission.budget.spendUsd = 39.5; });
    await writeFile(missionFile(tmpDir, 'sess-d'), 'not json', 'utf8');
    await writeFile(`${missionFile(tmpDir, 'sess-d')}.prev`, 'not json either', 'utf8');
    mockedTurn.mockImplementation(async () => DONE);
    const result = await runMessage('sess-d', { spendMaxUsd: 40 });
    expect(result.stopReason).toBe('spend_exhausted');
    expect(result.summary).toMatch(/mission record|cannot be read/i);
    expect(mockedTurn).not.toHaveBeenCalled();
  });

  it('refuses to run on a read error that is not a missing file (the path is a directory)', async () => {
    const file = missionFile(tmpDir, 'sess-e');
    await mkdir(file, { recursive: true });
    mockedTurn.mockImplementation(async () => DONE);
    const result = await runMessage('sess-e', { spendMaxUsd: 40 });
    expect(result.stopReason).toBe('spend_exhausted');
    expect(mockedTurn).not.toHaveBeenCalled();
  });
});

describe('the mission record is written while the run works (W1 point 3)', () => {
  it('takes the turns during the run, so a stop mid-run does not leave "turns 0" behind', async () => {
    let calls = 0;
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    mockedTurn.mockImplementation(async () => {
      calls += 1;
      if (calls <= 8) return turn({ text: 'reading', toolCalls: [{ id: `t${calls}`, name: 'list_files', input: { path: '.' } }] });
      // The run is still going here: the record is read before it ends.
      await hold;
      return DONE;
    });
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Task: build the thing');
    const budget = new ToolBudget(40, 60);
    const running = loop.run(makeContext('sess-live'), {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget,
      task: 'build the thing',
      spend: meter(),
      mission: { projectRoot: tmpDir, missionId: 'sess-live', limits: {} },
    });
    await vi.waitFor(async () => {
      const mid = await loadMission(tmpDir, 'sess-live');
      expect(mid?.budget.turnsUsed ?? 0).toBeGreaterThan(0);
    }, { timeout: 10_000 });
    release();
    const result = await running;
    expect(result.completed).toBe(true);
    // Every turn the run counted is in the record once it has ended.
    expect((await loadMission(tmpDir, 'sess-live'))!.budget.turnsUsed).toBe(budget.turnsUsed);
  });
});

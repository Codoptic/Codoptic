import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { loadMission } from '../missionStore';
import { missionFor } from '../run/shared';
import { recordDecision } from '../tools/missionTools';
import { nowId } from '@/components/code-space/workspace/helpers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// QA pass 3, QA-01: a session the browser creates is named by nowId('session') (`session:<ms>:<rand>`). Every run in
// such a session failed before the model call with "Invalid mission id". These tests use the id the browser makes,
// through the same path a browser run takes: missionFor, the loop's mission limits, and record_decision.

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
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-mission-browser-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'mission-browser-state-'));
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

function makeContext(sessionId: string, events: AgentSSEEvent[]): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-browser-session',
    projectId: 'proj-1',
    sessionId,
    autonomy: 'auto_safe_tools',
    emit: (event) => { events.push(event); },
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
  };
}

describe('a run in a session the browser created (QA-01)', () => {
  it('reaches the model, records a decision and counts the turn in the mission', async () => {
    const sessionId = nowId('session');
    expect(sessionId).toContain(':');
    let calls = 0;
    mockedTurn.mockImplementation(async () => {
      calls += 1;
      if (calls === 1) return turn({ toolCalls: [{ id: 'd1', name: 'record_decision', input: { kind: 'decision', text: 'keep the tokenizer' } }] });
      return turn({ stopReason: 'end_turn', text: 'Done.', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Recorded the decision.' } }] });
    });
    const events: AgentSSEEvent[] = [];
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Task: record a decision');
    await loop.run(makeContext(sessionId, events), {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(10, 20),
      task: 'record a decision',
      mission: missionFor({ sessionId }, tmpDir, 10),
    });
    expect(calls).toBeGreaterThanOrEqual(1);
    const failures = events.filter((event) => event.type === 'agent_error' || JSON.stringify(event).includes('Invalid mission id'));
    expect(failures).toEqual([]);
    const mission = await loadMission(tmpDir, sessionId);
    expect(mission?.id).toBe(sessionId);
    expect(mission?.decisions).toContain('keep the tokenizer');
    expect(mission?.budget.turnsUsed ?? 0).toBeGreaterThanOrEqual(1);
  });

  it('record_decision works on its own with a browser session id', async () => {
    const sessionId = nowId('session');
    const events: AgentSSEEvent[] = [];
    const result = await recordDecision({ id: 'd', name: 'record_decision', input: { kind: 'open_question', text: 'which parser?' } }, makeContext(sessionId, events));
    expect(result.isError).toBeFalsy();
    expect((await loadMission(tmpDir, sessionId))?.openQuestions).toEqual(['which parser?']);
  });
});

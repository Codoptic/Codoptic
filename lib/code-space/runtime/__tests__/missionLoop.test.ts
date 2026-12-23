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
import { updateMission } from '../missionStore';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// Long-horizon audit, group A: across forced compactions the constitution appears once (M1), the durable mission
// block is re-read after every compaction (F1, F2), and decisions and declined actions survive (F8, M2).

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
const CONSTITUTION = 'CONSTITUTION-MARK-7 follow the house rules';
const BRIEF = 'GOAL-HEAD-1 read every module and fix the parser. GOAL-TAIL-9 keep tests/ untouched.';
const envBefore = { compact: process.env.CODE_SPACE_COMPACT_TOKENS, state: process.env.CODOPTIC_STATE_DIR };

let tmpDir: string;
let stateDir: string;
let compactionCount = 0;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-mission-loop-'));
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'mission-loop-state-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
  process.env.CODE_SPACE_COMPACT_TOKENS = '8000';
  mockedTurn.mockReset();
  compactionCount = 0;
});

afterEach(async () => {
  if (envBefore.compact === undefined) delete process.env.CODE_SPACE_COMPACT_TOKENS;
  else process.env.CODE_SPACE_COMPACT_TOKENS = envBefore.compact;
  if (envBefore.state === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = envBefore.state;
  await rm(tmpDir, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

function makeContext(events: AgentSSEEvent[]): CodeAgentContext {
  return {
    root: tmpDir,
    runId: 'run-mission',
    projectId: 'proj-1',
    sessionId: 'sess-mission',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async (type: string) => {
      if (type === 'context.compacted') compactionCount += 1;
    },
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

/** Twelve reads of 6 KB files, so the thread grows past the forced 8k-token threshold several times. */
async function scriptedReads(count: number): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    await writeFile(path.join(tmpDir, `module${index}.txt`), `module ${index} ${'lorem ipsum dolor sit amet '.repeat(340)}\n`, 'utf8');
  }
  seenRequests = [];
  let call = 0;
  mockedTurn.mockImplementation(async (_session, messages) => {
    seenRequests.push(messages.map((message) => ({ ...message })));
    call += 1;
    if (call <= count) {
      return turn({ text: `Reading module ${call - 1}. ${'working notes '.repeat(250)}`, toolCalls: [{ id: `r${call}`, name: 'read_file', input: { path: `module${call - 1}.txt` } }] });
    }
    return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Read all modules.' } }] });
  });
}

/** Every request the scripted provider received, in order. */
let seenRequests: ChatMessage[][] = [];

function countOf(messages: ChatMessage[], needle: string): number {
  // A folder rule arrives inside a read_file result (audit H1: history is no longer wiped between compactions), so the
  // model sees it in either the message text or a tool result.
  return messages.reduce((total, message) => total + (message.content.includes(needle) ? 1 : 0) + (message.toolResults ?? []).filter((result) => result.content.includes(needle)).length, 0);
}

describe('mission durability inside the loop', () => {
  it('keeps the constitution to one copy on every request across compactions (M1)', async () => {
    await scriptedReads(20);
    const events: AgentSSEEvent[] = [];
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', `Task: ${BRIEF}`);
    await loop.run(makeContext(events), {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(40, 60),
      task: BRIEF,
      constitution: CONSTITUTION,
    });
    expect(compactionCount).toBeGreaterThanOrEqual(2);
    for (const request of seenRequests) expect(countOf(request, 'CONSTITUTION-MARK-7')).toBeLessThanOrEqual(1);
    // No mission here: the original brief must still be in the request after every compaction (audit H2).
    expect(countOf(seenRequests.at(-1) ?? [], 'GOAL-HEAD-1')).toBeGreaterThanOrEqual(1);
  });

  it('re-reads the mission block after each compaction, with the brief tail and the budget (F1, F2)', async () => {
    await scriptedReads(20);
    await updateMission(tmpDir, 'sess-mission', (mission) => { mission.goal = BRIEF; });
    const events: AgentSSEEvent[] = [];
    const loop = new CodeAgentLoop();
    loop.seed('system', `Task: ${BRIEF}`);
    await loop.run(makeContext(events), {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(40, 60),
      task: BRIEF,
      mission: { projectRoot: tmpDir, missionId: 'sess-mission', limits: { turnsMax: 60 } },
    });
    const late = seenRequests.at(-1) ?? [];
    expect(countOf(late, 'Mission state (durable record')).toBe(1);
    expect(countOf(late, 'GOAL-TAIL-9')).toBeGreaterThanOrEqual(1);
    expect(countOf(late, 'up to 60 in one message')).toBe(1);
    expect(countOf(late, 'GOAL-HEAD-1')).toBeGreaterThanOrEqual(1);
  });

  it('carries decisions and declined actions across compactions (M2, F8)', async () => {
    await scriptedReads(20);
    await updateMission(tmpDir, 'sess-mission', (mission) => {
      mission.goal = BRIEF;
      mission.decisions.push('DECISION-MARK-9 use the existing tokenizer');
      mission.rejections.push('REJECTED-MARK-3 run_command rm -rf dist');
    });
    const events: AgentSSEEvent[] = [];
    const loop = new CodeAgentLoop();
    loop.seed('system', `Task: ${BRIEF}`);
    await loop.run(makeContext(events), {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(40, 60),
      task: BRIEF,
      mission: { projectRoot: tmpDir, missionId: 'sess-mission' },
    });
    const late = seenRequests.at(-1) ?? [];
    expect(late.some((message) => message.content.includes('Decisions: DECISION-MARK-9'))).toBe(true);
    expect(countOf(late, 'REJECTED-MARK-3')).toBeGreaterThanOrEqual(1);
    expect(late.some((message) => message.content.includes('Decisions: none recorded'))).toBe(false);
  });
});

describe('folder rules after a wipe', () => {
  it('keeps a folder rule visible to the model while the history is append-only (audit H1, H3)', async () => {
    await mkdir(path.join(tmpDir, 'pkg'), { recursive: true });
    await writeFile(path.join(tmpDir, 'pkg', 'AGENTS.md'), 'FOLDER-RULE-MARK-5 always use tabs in this folder.\n', 'utf8');
    await writeFile(path.join(tmpDir, 'pkg', 'a.txt'), `${'pkg file body line. '.repeat(20)}\n`, 'utf8');
    for (let index = 0; index < 9; index += 1) {
      await writeFile(path.join(tmpDir, `filler${index}.txt`), 'x\n', 'utf8');
    }
    const script: AssistantTurn[] = [
      turn({ text: 'Reading the package file.', toolCalls: [{ id: 'p0', name: 'read_file', input: { path: 'pkg/a.txt' } }] }),
      ...Array.from({ length: 9 }, (_, index) => turn({
        text: `Filler note ${index}. ${'working notes '.repeat(200)}`,
        toolCalls: [{ id: `f${index}`, name: 'read_file', input: { path: `filler${index}.txt` } }],
      })),
      turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] }),
    ];
    let call = 0;
    seenRequests = [];
    mockedTurn.mockImplementation(async (_session, messages) => {
      seenRequests.push(messages.map((message) => ({ ...message })));
      const next = script[call];
      call += 1;
      return next ?? turn({ stopReason: 'end_turn', toolCalls: [{ id: 'end', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] });
    });
    const events: AgentSSEEvent[] = [];
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Read the package and the fillers.');
    await loop.run(makeContext(events), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(40, 60) });
    expect(compactionCount).toBe(0);
    const late = seenRequests.at(-1) ?? [];
    expect(late.some((message) => message.content.includes('pkg/AGENTS.md') || (message.toolResults ?? []).some((result) => result.content.includes('pkg/AGENTS.md')))).toBe(true);
    expect(countOf(late, 'FOLDER-RULE-MARK-5')).toBeGreaterThanOrEqual(1);
  });
});

describe('resume restores the mission', () => {
  it('puts the mission block into the first request of a resumed thread', async () => {
    await updateMission(tmpDir, 'sess-resume', (mission) => {
      mission.goal = BRIEF;
      mission.decisions.push('DECISION-MARK-9 use the existing tokenizer');
    });
    seenRequests = [];
    mockedTurn.mockImplementation(async (_session, messages) => {
      seenRequests.push(messages.map((message) => ({ ...message })));
      return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Resumed.' } }] });
    });
    const loop = new CodeAgentLoop();
    loop.importThread([
      { role: 'system', content: 'System contract.' },
      { role: 'user', content: `Task: ${BRIEF}` },
      { role: 'assistant', content: 'Earlier answer.' },
    ]);
    loop.appendUserMessage('Continue from where you stopped.');
    await loop.run(makeContext([]), {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(40, 60),
      task: BRIEF,
      mission: { projectRoot: tmpDir, missionId: 'sess-resume' },
    });
    const first = seenRequests[0] ?? [];
    expect(countOf(first, 'Mission state (durable record')).toBe(1);
    expect(countOf(first, 'DECISION-MARK-9')).toBeGreaterThanOrEqual(1);
  });

  it('replaces a stale mission block with the current record, so decisions made after the last compaction are not lost (QA M3)', async () => {
    await updateMission(tmpDir, 'sess-stale', (mission) => {
      mission.goal = BRIEF;
      mission.decisions.push('OLD-DECISION-1 keep the parser');
      mission.decisions.push('NEW-DECISION-2 drop the cache layer');
      mission.rejections.push('REJECTED-NEW-4 npm install left-pad');
    });
    seenRequests = [];
    mockedTurn.mockImplementation(async (_session, messages) => {
      seenRequests.push(messages.map((message) => ({ ...message })));
      return turn({ stopReason: 'end_turn', toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Resumed.' } }] });
    });
    const loop = new CodeAgentLoop();
    loop.importThread([
      { role: 'system', content: 'System contract.' },
      { role: 'user', content: 'Mission state (durable record, re-read after every compaction; trust it over memory):\nDecisions and directions:\n- OLD-DECISION-1 keep the parser', harness: 'reload' },
      { role: 'user', content: `Task: ${BRIEF}` },
      { role: 'assistant', content: 'Earlier answer.' },
    ]);
    loop.appendUserMessage('Continue from where you stopped.');
    await loop.run(makeContext([]), {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(40, 60),
      task: BRIEF,
      mission: { projectRoot: tmpDir, missionId: 'sess-stale' },
    });
    const first = seenRequests[0] ?? [];
    expect(countOf(first, 'Mission state (durable record')).toBe(1);
    expect(countOf(first, 'NEW-DECISION-2')).toBeGreaterThanOrEqual(1);
    expect(countOf(first, 'REJECTED-NEW-4')).toBeGreaterThanOrEqual(1);
  });
});

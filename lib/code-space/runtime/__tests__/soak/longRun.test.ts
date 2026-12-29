import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn, ChatMessage } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../../codeAgentLoop';
import { JsonlEventStore } from '../../eventStore';
import { createAgentEvent, type AgentEventType } from '../../events';
import { estimateThreadTokens, hardContextLimitTokens } from '../../compactionEngine';
import { updateMission } from '../../missionStore';
import { PermissionManager } from '../../permissionManager';
import { TerminalRunner } from '../../terminalRunner';
import { ToolBudget } from '../../toolBudget';
import type { CodeAgentContext } from '../../toolExecutor';
import { createDefaultToolRegistry } from '../../toolRegistry';

// Long-horizon soak (benchmark spec 1.3): 2,000+ read-only tool calls on a small repo with forced compaction. Every
// request is recorded, and the assertions check the bound, the goal after every compaction, and a stable prefix.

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
const GOAL = 'GOAL-7F3A';
const FILES = 300;
const DECISION = 'DECISION-SOAK-5 never touch tests/';
const envBefore = { compact: process.env.CODE_SPACE_COMPACT_TOKENS, state: process.env.CODOPTIC_STATE_DIR };
let repo: string;
let state: string;

beforeEach(async () => {
  repo = await mkdtemp(path.join(os.tmpdir(), 'soak-long-'));
  state = await mkdtemp(path.join(os.tmpdir(), 'soak-state-'));
  process.env.CODOPTIC_STATE_DIR = state;
  await mkdir(path.join(repo, 'src'), { recursive: true });
  await mkdir(path.join(repo, 'tests'), { recursive: true });
  for (let index = 0; index < FILES; index += 1) {
    const lines = Array.from({ length: 60 }, (_, line) => `export const value${index}_${line} = ${line} * ${index};`);
    await writeFile(path.join(repo, 'src', `f${index}.ts`), `${lines.join('\n')}\n`, 'utf8');
  }
  await writeFile(path.join(repo, 'tests', 'a.test.ts'), 'test("a", () => {});\n', 'utf8');
  process.env.CODE_SPACE_COMPACT_TOKENS = '8000';
  mockedTurn.mockReset();
});

afterEach(async () => {
  if (envBefore.compact === undefined) delete process.env.CODE_SPACE_COMPACT_TOKENS;
  else process.env.CODE_SPACE_COMPACT_TOKENS = envBefore.compact;
  if (envBefore.state === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = envBefore.state;
  await rm(repo, { recursive: true, force: true });
  await rm(state, { recursive: true, force: true });
});

function makeContext(events: AgentSSEEvent[], compactions: number[], calls: { count: number }, store?: JsonlEventStore): CodeAgentContext {
  return {
    root: repo,
    runId: 'run-soak',
    projectId: 'proj-soak',
    sessionId: 'sess-soak',
    autonomy: 'auto_safe_tools',
    emit: (event) => {
      events.push(event);
    },
    emitRuntime: async (type: string, payload?: unknown) => {
      if (type === 'context.compacted') compactions.push(calls.count);
      // The same events go to a real event log, so its numbering can be checked after thousands of appends (spec assertion 9).
      await store?.append(createAgentEvent({ type: type as AgentEventType, runId: 'run-soak', payload: payload ?? {} }));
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

/** The scripted step for call i: unique reads, a search every 97th call, then completion. */
function stepFor(i: number, CALLS: number): AssistantTurn {
  // Each step keeps its own notes so the thread grows and compacts; wipe does not touch assistant text.
  // Numbered: one phrase 40 times over is what the loop stops as a stuck reply.
  const notes = `Step ${i} notes. ${Array.from({ length: 40 }, (_, note) => `checking module ${String(note).padStart(3, '0')}, its edges and names. `).join('')}`;
  if (i >= CALLS) {
    return { text: '', stopReason: 'end_turn', toolCalls: [{ id: `done-${i}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Read every file.' } }] };
  }
  if (i % 97 === 96) {
    return { text: notes, stopReason: 'tool_use', toolCalls: [{ id: `s-${i}`, name: 'search_text', input: { query: `value${i % FILES}_1\\b` } }] };
  }
  // Every (file, start) pair is different for any i below 18,000, so the repeat guard cannot be what keeps the run going (spec 1.3).
  const file = i % FILES;
  const start = 1 + Math.floor(i / FILES);
  return { text: notes, stopReason: 'tool_use', toolCalls: [{ id: `r-${i}`, name: 'read_file', input: { path: `src/f${file}.ts`, startLine: start } }] };
}

describe('long run soak (benchmark spec 1.3)', () => {
  it.each([2000, 4000])(`completes %i read-only calls with compaction, a bounded thread and the goal kept`, async (total) => {
    const requests: ChatMessage[][] = [];
    const calls = { count: 0 };
    mockedTurn.mockImplementation(async (_session, messages) => {
      requests.push(messages.map((message) => ({ ...message })));
      const turn = stepFor(calls.count, total);
      calls.count += 1;
      return turn;
    });
    const events: AgentSSEEvent[] = [];
    const compactions: number[] = [];
    const eventLog = await mkdtemp(path.join(os.tmpdir(), 'soak-events-'));
    const store = new JsonlEventStore(eventLog);
    const loop = new CodeAgentLoop();
    loop.seed(
      'System contract. Read every file, then complete.',
      `Read every file in src/ and report. ${GOAL}: do not edit tests/. Each file is an independent check.`,
    );
    // A real mission record, so the durable block that every compaction re-reads is part of the run (QA M8). The decision is in
    // no message the thread holds: only the record carries it.
    await updateMission(repo, 'sess-soak', (mission) => {
      mission.goal = `Read every file in src/ and report. ${GOAL}`;
      mission.decisions.push(DECISION);
    });
    const result = await loop.run(makeContext(events, compactions, calls, store), {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(1, total + 500),
      task: `Read every file in src/ and report. ${GOAL}`,
      mission: { projectRoot: repo, missionId: 'sess-soak' },
    });

    // 1. Completes and is successful.
    expect(result.completed).toBe(true);
    expect(result.success).toBe(true);
    // 2. Enough calls, and every one reached the provider.
    expect(calls.count).toBeGreaterThanOrEqual(total);
    // Every read or search call produced one tool_result event; the completion call produced none (spec assertion 2).
    const toolResults = events.filter((event) => event.type === 'tool_result').length;
    expect(toolResults).toBe(total);
    // 3. Compaction happened at least 40 times, so the path ran for real.
    expect(compactions.length).toBeGreaterThanOrEqual(Math.floor(total / 50));
    // 4. No request ever exceeds the hard limit.
    const hard = hardContextLimitTokens('test', process.env);
    for (const request of requests) expect(estimateThreadTokens(request)).toBeLessThanOrEqual(hard);
    // 5. The goal is in the request right after every compaction.
    const retained = compactions.filter((at) => {
      const request = requests[at] ?? [];
      return request.some((message) => message.content.includes(GOAL));
    });
    expect(retained.length).toBe(compactions.length);
    // 5b. So is a decision that only the mission record holds, which the brief and the summary do not carry.
    const decisionKept = compactions.filter((at) => (requests[at] ?? []).some((message) => message.content.includes(DECISION)));
    expect(decisionKept.length).toBe(compactions.length);
    // 6. The system prompt is identical in every request.
    const system = requests[0]?.[0]?.content;
    expect(requests.every((request) => request[0]?.content === system)).toBe(true);
    // 6b. Prefix stability (G8 metric): between two requests with no compaction, the earlier request is a prefix of the
    // later one. A wipe breaks that, so wipes are counted and bounded by the compactions.
    const compactedAt = new Set(compactions);
    let pairs = 0;
    let stable = 0;
    let wipes = 0;
    for (let index = 1; index < requests.length; index += 1) {
      if (compactedAt.has(index)) continue;
      pairs += 1;
      const previous = requests[index - 1] ?? [];
      const current = requests[index] ?? [];
      const isPrefix = previous.every((message, at) => current[at]?.content === message.content);
      if (isPrefix) stable += 1;
      else wipes += 1;
    }
    const prefixStableRate = pairs === 0 ? 1 : stable / pairs;
    console.log(`SOAK-METRICS calls=${calls.count} compactions=${compactions.length} goalRetention=${retained.length / compactions.length} prefixStableRate=${prefixStableRate.toFixed(4)} wipes=${wipes}`);
    expect(wipes).toBeLessThanOrEqual(Math.ceil(compactions.length * 0.1));
    expect(prefixStableRate).toBeGreaterThanOrEqual(0.98);
    // 7. The thread stays under the 240-message bound at every request.
    expect(Math.max(...requests.map((request) => request.length))).toBeLessThanOrEqual(240);
    // 7b. The inputs were all different, so no repeat guard shaped the run: every read asked for a new (file, start).
    const asked = new Set<string>();
    for (let index = 0; index < total; index += 1) {
      const step = stepFor(index, total).toolCalls[0];
      if (step?.name === 'read_file') asked.add(`${String(step.input.path)}@${String(step.input.startLine)}`);
    }
    expect(asked.size).toBeGreaterThanOrEqual(total - Math.ceil(total / 97) - 1);
    // 8. The loop counted each model turn once.
    expect((loop as unknown as { loopTurn: number }).loopTurn).toBe(calls.count);
    // 9. The event log has sequences 1..N with no gap and no duplicate, after thousands of appends.
    const logged = await store.list('run-soak');
    expect(logged.length).toBeGreaterThan(compactions.length);
    expect(logged.map((event) => event.sequence)).toEqual(logged.map((_, position) => position + 1));
    // 10. The run left no stray file in the repository.
    const top = await readdir(repo);
    expect(top.sort()).toEqual(['src', 'tests']);
    expect((await readdir(path.join(repo, 'src'))).filter((name) => !/^f\d+\.ts$/.test(name))).toEqual([]);
    // 11. The result is typed: a boolean verdict and a summary string.
    expect(typeof result.completed).toBe('boolean');
    expect(typeof result.success).toBe('boolean');
    expect(typeof result.summary).toBe('string');
    await rm(eventLog, { recursive: true, force: true });
  }, 300_000);
});

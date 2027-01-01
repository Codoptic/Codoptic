import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { CodeAgentLoop } from '../codeAgentLoop';
import { LONG_WORK_TURNS, ToolBudget } from '../toolBudget';
import type { CodeAgentContext } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { TodoBoard } from '../todoBoard';
import { changeJournal, loadJournal } from '../loopJournal/store';
import { emptyJournal } from '../loopJournal/journal';

// A reply with no tool call used to end every run. Models narrate their next step and stop ("Now I have a comprehensive understanding of
// the codebase. Let me write the SPEC.md file." - re-bench r1 writer-score phase A: 13 reads, 247 s, empty SPEC.md). A keyword check on the
// last sentence caught some of these, once per run. Code mode now finishes only through attempt_completion: any text-only reply goes back,
// twice in a row for the main run, and for a helper until it finishes or its turns run out, with no phrase matching.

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
const turn = (partial: Partial<AssistantTurn>): AssistantTurn => ({ text: '', toolCalls: [], stopReason: 'tool_use', ...partial });
let tmpDir: string;

beforeEach(async () => {
  tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-announced-gate-'));
  mockedTurn.mockReset();
});
afterEach(async () => {
  await rm(tmpDir, { recursive: true, force: true });
});

async function run(script: Array<Partial<AssistantTurn>>, requireCompletionCall = true): Promise<{ users: string[]; summary: string | undefined; calls: number; success: boolean; results: string[] }> {
  await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
  let call = 0;
  mockedTurn.mockImplementation(async () => turn(script[Math.min(call++, script.length - 1)]!));
  const ctx = {
    root: tmpDir, runId: 'run-ann', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
    emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
    ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
    registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-ann'),
  } as unknown as CodeAgentContext;
  const loop = new CodeAgentLoop();
  loop.seed('System contract.', 'Task: build a CLI');
  const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'build a CLI', requireCompletionCall });
  const users = loop.messages.filter((message) => message.role === 'user').map((message) => message.content);
  const results = loop.messages.flatMap((message) => message.toolResults ?? []).map((item) => item.content);
  return { users, summary: result.summary, calls: call, success: result.success, results };
}

const TURNED_BACK = /Your reply called no tool, so (?:the run is still open|nothing was done)/;

describe('a reply that calls no tool, when the run must finish through attempt_completion', () => {
  const list = turn({ toolCalls: [{ id: 'l1', name: 'list_files', input: { path: '.' } }] });
  const narrate = turn({ stopReason: 'end_turn', text: 'Now I have a comprehensive understanding of the codebase. Let me write the SPEC.md file.' });
  const create = turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '# Spec\n' }] } }] });

  it('is sent back and the run goes on to do the work', async () => {
    const { users, calls } = await run([list, narrate, create, turn({ stopReason: 'end_turn', text: 'Wrote SPEC.md.' })]);
    expect(users.join('\n')).toMatch(TURNED_BACK);
    expect(calls).toBeGreaterThanOrEqual(3);
    expect(existsSync(path.join(tmpDir, 'SPEC.md'))).toBe(true);
  });

  it('is sent back whatever the words, with no phrase matching', async () => {
    const { users } = await run([list, turn({ stopReason: 'end_turn', text: 'SPEC.md is next on the list.' }), create]);
    expect(users.join('\n')).toMatch(TURNED_BACK);
  });

  it('is sent back after files changed too, when the model stops mid-task', async () => {
    const { users } = await run([create, turn({ stopReason: 'end_turn', text: 'Created SPEC.md. Running the tests now.' }), list]);
    expect(users.join('\n')).toMatch(TURNED_BACK);
  });

  it('ends the run after two sends back in a row, so a model that never calls a tool cannot loop', async () => {
    const { users, calls, summary } = await run([list, narrate, narrate, narrate, narrate]);
    expect(users.filter((text) => TURNED_BACK.test(text))).toHaveLength(2);
    expect(calls).toBe(4);
    expect(summary).toMatch(/Let me write/);
    // It never called attempt_completion, so the run did not succeed (a narrated promise is not a finished task).
    expect((await run([list, narrate, narrate, narrate])).success).toBe(false);
  });

  it('resets the count once a tool runs', async () => {
    const { users } = await run([narrate, narrate, list, narrate, narrate, narrate]);
    expect(users.filter((text) => TURNED_BACK.test(text))).toHaveLength(4);
  });
});

// Asked to "Reply with the single word ready. Do not use any tool.", a free model answered "ready" in 3 s. The note then said that
// nothing was done and that its next reply must be a tool call, so it looked for work, changed a file nobody had named and ran for 75 s.
describe('the note that sends a reply back', () => {
  const answer = turn({ stopReason: 'end_turn', text: 'ready' });
  const note = (users: string[]) => users.find((text) => /called no tool/.test(text)) ?? '';

  it('quotes the message and lets an answer that covers it finish the run, with nothing else done', async () => {
    const { users } = await run([answer, turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { summary: 'ready' } }] })]);
    expect(note(users)).toContain('"build a CLI"');
    expect(note(users)).toMatch(/already gives everything .* asks for, call attempt_completion now with that same answer/);
    expect(note(users)).toMatch(/Change no file and run no command it does not ask for/);
  });

  it('does not say that nothing was done, which sent a model looking for work', async () => {
    const { users } = await run([answer]);
    expect(users.join('\n')).not.toMatch(/nothing was done/);
  });

  it('is the only question an unchanged run gets: the finish call after it is accepted at once', async () => {
    const { calls, results, success } = await run([answer, turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, summary: 'ready', completedOriginalRequest: true } }] })]);
    expect(results.join('\n')).not.toMatch(/No files were changed in this run/);
    expect(calls).toBe(2);
    expect(success).toBe(true);
  });

  it('does not stand in for that question once the model has gone on working', async () => {
    const list = turn({ toolCalls: [{ id: 'l1', name: 'list_files', input: { path: '.' } }] });
    const { results } = await run([answer, list, turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, summary: 'ready', completedOriginalRequest: true } }] })]);
    expect(results.join('\n')).toMatch(/No files were changed in this run/);
  });

  it('still asks for the work when the message asks for work', async () => {
    const { users } = await run([turn({ stopReason: 'end_turn', text: 'Let me write the CLI.' })]);
    expect(note(users)).toMatch(/asks for work that is not done yet, do it now with your tools/);
  });
});

// Re-bench nem-c: the main run ended after its two send-backs, the count stayed spent, and each repair pass then got a
// single talk-only reply. The run gave up with 27 minutes left and the module half written.
describe('a run sent back to work after it ended', () => {
  it('gets its own two send-backs', async () => {
    let call = 0;
    mockedTurn.mockImplementation(async () => turn({ stopReason: 'end_turn', text: `Let me append the rest (${call++}).` }));
    const ctx = {
      root: tmpDir, runId: 'run-again', projectId: 'p', sessionId: 's', autonomy: 'full_access_local',
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-again'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: build a CLI');
    const opts = { session: { id: 'openai' as const, model: 'test', apiKey: '' }, budget: new ToolBudget(10, 20), task: 'build a CLI', requireCompletionCall: true };
    await loop.run(ctx, opts);
    expect(call).toBe(3);
    await loop.continueWith('Validation failed. Fix it.', ctx, opts);
    expect(call).toBe(6);
  });
});

describe('a reply that calls no tool, in a mode that answers in text', () => {
  it('ends the run with the reply as the answer', async () => {
    const { users, summary, calls } = await run([turn({ stopReason: 'end_turn', text: 'The repository holds only README.md.' })], false);
    expect(users.join('\n')).not.toMatch(TURNED_BACK);
    expect(summary).toMatch(/only README/);
    expect(calls).toBe(1);
  });
});

/** Makes folders `prefix0` .. `prefix{count-1}` under root, so each listing in a test is of a folder that is there. */
async function makeFolders(root: string, prefix: string, count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) await mkdir(path.join(root, `${prefix}${i}`), { recursive: true });
}

describe('a helper that must finish through attempt_completion', () => {
  it('is sent back when it only narrates, then goes on to finish', async () => {
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    const script = [
      turn({ toolCalls: [{ id: 'l1', name: 'list_files', input: { path: '.' } }] }),
      turn({ stopReason: 'end_turn', text: 'I have the picture. Let me write the report.' }),
      turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, summary: 'README.md is the only file.' } }] }),
    ];
    let call = 0;
    mockedTurn.mockImplementation(async () => turn(script[Math.min(call++, script.length - 1)]!));
    const ctx = {
      root: tmpDir, runId: 'run-help', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', isSubagent: true,
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: report the files');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 10), task: 'report the files', requireCompletionCall: true });
    const users = loop.messages.filter((message) => message.role === 'user').map((message) => message.content);
    expect(users.join('\n')).toMatch(TURNED_BACK);
    expect(users.join('\n')).toMatch(/attempt_completion/);
    expect(users.join('\n')).not.toMatch(/ask_clarifying_questions/);
    expect(result.success).toBe(true);
    expect(call).toBeGreaterThanOrEqual(3);
  });

  it('keeps sending a helper back after two narrations, so it does not finish early', async () => {
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    const narrate = turn({ stopReason: 'end_turn', text: 'I have the picture. Let me write the report.' });
    const script = [
      turn({ toolCalls: [{ id: 'l1', name: 'list_files', input: { path: '.' } }] }),
      narrate, narrate, narrate,
      turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, summary: 'README.md is the only file.' } }] }),
    ];
    let call = 0;
    mockedTurn.mockImplementation(async () => turn(script[Math.min(call++, script.length - 1)]!));
    const ctx = {
      root: tmpDir, runId: 'run-help-long', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', isSubagent: true,
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help-long'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: report the files');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 20), task: 'report the files', requireCompletionCall: true });
    const users = loop.messages.filter((message) => message.role === 'user').map((message) => message.content);
    expect(users.filter((text) => TURNED_BACK.test(text)).length).toBeGreaterThanOrEqual(3);
    expect(result.success).toBe(true);
  });

  it('keeps sending a helper back after eight narrations, so a long helper task does not end early', async () => {
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    const narrate = turn({ stopReason: 'end_turn', text: 'I have the picture. Let me write the report.' });
    const script = [
      turn({ toolCalls: [{ id: 'l1', name: 'list_files', input: { path: '.' } }] }),
      narrate, narrate, narrate, narrate, narrate, narrate, narrate, narrate, narrate,
      turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, summary: 'README.md is the only file.' } }] }),
    ];
    let call = 0;
    mockedTurn.mockImplementation(async () => turn(script[Math.min(call++, script.length - 1)]!));
    const ctx = {
      root: tmpDir, runId: 'run-help-longer', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', isSubagent: true,
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help-longer'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: report the files');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40), task: 'report the files', requireCompletionCall: true });
    const users = loop.messages.filter((message) => message.role === 'user').map((message) => message.content);
    expect(users.filter((text) => TURNED_BACK.test(text)).length).toBeGreaterThanOrEqual(9);
    expect(result.success).toBe(true);
  });

  it('holds a helper that changed source until a check has passed, the same way the main run is held', async () => {
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }), 'utf8');
    const script = [
      turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'src.ts', content: 'export const answer = 1;\n' }] } }] }),
      turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote src.ts.' } }] }),
      turn({ toolCalls: [{ id: 'd2', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote src.ts. No check could run here.' } }] }),
      turn({ toolCalls: [{ id: 'd3', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote src.ts. No check could run here.' } }] }),
    ];
    let call = 0;
    mockedTurn.mockImplementation(async () => turn(script[Math.min(call++, script.length - 1)]!));
    const ctx = {
      root: tmpDir, runId: 'run-help-evidence', projectId: 'p', sessionId: 's', autonomy: 'full_access_local', isSubagent: true,
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help-evidence'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: write src.ts');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 20), task: 'write src.ts', requireCompletionCall: true });
    const held = loop.messages.flatMap((message) => message.toolResults ?? []).map((item) => item.content).filter((text) => /no test, typecheck, lint or build has passed/.test(text));
    expect(held.length).toBeGreaterThanOrEqual(1);
    expect(result.success).toBe(true);
  });

  it('holds a helper whose own journal round is still open, and does not touch the parent journal', async () => {
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    const helperSession = 's/helper/h-open';
    await changeJournal(helperSession, (journal) => {
      const next = emptyJournal(helperSession, Date.now());
      next.rounds = [{
        n: 1, startedAt: Date.now() - 1_000,
        entries: [{ stage: 'Revalidate', at: Date.now(), runId: 'run-help-journal', summary: '1 test still fails', acceptance: 'fail', open: 1, evidence: [] }],
        decision: 'continue', decisionNote: 'Round 1 is not passing yet. Start the next round at Investigate.',
      }];
      journal.rounds = next.rounds;
      journal.updatedAt = Date.now();
    });
    const script = [
      turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, summary: 'Done.' } }] }),
      turn({ toolCalls: [{ id: 'd2', name: 'attempt_completion', input: { success: true, summary: 'Done.' } }] }),
    ];
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      if (call === 1) {
        await changeJournal(helperSession, (journal) => {
          journal.rounds.at(-1)!.decision = 'complete';
          journal.rounds.at(-1)!.decisionNote = 'Round 1 passed.';
        });
      }
      return turn(script[Math.min(call++, script.length - 1)]!);
    });
    const ctx = {
      root: tmpDir, runId: 'run-help-journal', projectId: 'p', sessionId: 's', journalId: helperSession, autonomy: 'full_access_local', isSubagent: true,
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help-journal'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: keep going until the journal is complete');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 20), task: 'keep going', requireCompletionCall: true });
    const held = loop.messages.flatMap((message) => message.toolResults ?? []).map((item) => item.content).filter((text) => /Cannot complete yet/.test(text));
    expect(held.length).toBeGreaterThanOrEqual(1);
    expect(result.success).toBe(true);
    expect((await loadJournal('s')).rounds).toEqual([]);
  });

  it('lets a helper that worked ten turns finish without a journal', async () => {
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    const helperSession = 's/helper/h-ten';
    const reads = Array.from({ length: 10 }, (_, i) => turn({ toolCalls: [{ id: `l${i}`, name: 'list_files', input: { path: `d${i}` } }] }));
    const finish = turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, summary: 'Done.' } }] });
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      call += 1;
      return turn(call <= 10 ? reads[call - 1]! : finish);
    });
    const ctx = {
      root: tmpDir, runId: 'run-help-ten', projectId: 'p', sessionId: 's', journalId: helperSession, autonomy: 'full_access_local', isSubagent: true,
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help-ten'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: keep going until the work is finished');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 30), task: 'keep going', requireCompletionCall: true });
    expect(result.success).toBe(true);
    expect((await loadJournal(helperSession)).rounds).toEqual([]);
    expect(loop.messages.some((message) => message.role === 'user' && /loop journal is already open/.test(message.content))).toBe(false);
  }, 30_000);

  it('holds a helper that has already worked as long as a long run until its own journal records a complete round', async () => {
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    const helperSession = 's/helper/h-long';
    // Each listing is of a folder that exists, so it is real work rather than a repeat of a failed call.
    await makeFolders(tmpDir, 'd', LONG_WORK_TURNS);
    const reads = Array.from({ length: LONG_WORK_TURNS }, (_, i) => turn({ toolCalls: [{ id: `l${i}`, name: 'list_files', input: { path: `d${i}` } }] }));
    const finish = turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, summary: 'Done.' } }] });
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      call += 1;
      if (call > LONG_WORK_TURNS + 1) {
        await changeJournal(helperSession, (journal) => {
          const round = journal.rounds.at(-1);
          if (round) {
            round.decision = 'complete';
            round.decisionNote = 'Round 1 passed.';
          }
        });
      }
      return turn(call <= LONG_WORK_TURNS ? reads[call - 1]! : finish);
    });
    const ctx = {
      root: tmpDir, runId: 'run-help-long-journal', projectId: 'p', sessionId: 's', journalId: helperSession, autonomy: 'full_access_local', isSubagent: true,
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help-long-journal'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: keep going until the work is finished');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, LONG_WORK_TURNS + 12), task: 'keep going', requireCompletionCall: true });
    const held = loop.messages.flatMap((message) => message.toolResults ?? []).map((item) => item.content).filter((text) => /still open: record Investigate next/.test(text));
    expect(held.length).toBeGreaterThanOrEqual(1);
    expect(result.success).toBe(true);
    expect((await loadJournal('s')).rounds).toEqual([]);
    expect((await loadJournal(helperSession)).rounds[0]?.n).toBe(1);
    expect(loop.messages.some((message) => message.role === 'user' && /loop journal is already open/.test(message.content))).toBe(true);
  }, 30_000);

  it('opens a helper journal at as long as a long run even when the helper has not tried to finish', async () => {
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    const helperSession = 's/helper/h-open';
    // Each listing is of a folder that exists, so it is real work rather than a repeat of a failed call.
    await makeFolders(tmpDir, 'd', LONG_WORK_TURNS);
    const reads = Array.from({ length: LONG_WORK_TURNS }, (_, i) => turn({ toolCalls: [{ id: `o${i}`, name: 'list_files', input: { path: `d${i}` } }] }));
    const finish = turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, summary: 'Done.' } }] });
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      call += 1;
      if (call === LONG_WORK_TURNS + 1) expect((await loadJournal(helperSession)).rounds[0]?.n).toBe(1);
      if (call > LONG_WORK_TURNS + 1) {
        await changeJournal(helperSession, (journal) => {
          const round = journal.rounds.at(-1);
          if (round) {
            round.decision = 'complete';
            round.decisionNote = 'Round 1 passed.';
          }
        });
      }
      return turn(call <= LONG_WORK_TURNS ? reads[call - 1]! : call === LONG_WORK_TURNS + 1 ? reads[0]! : finish);
    });
    const ctx = {
      root: tmpDir, runId: 'run-help-open-journal', projectId: 'p', sessionId: 's', journalId: helperSession, autonomy: 'full_access_local', isSubagent: true,
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help-open-journal'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: keep going until the work is finished');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, LONG_WORK_TURNS + 12), task: 'keep going', requireCompletionCall: true });
    expect(result.success).toBe(true);
    expect((await loadJournal(helperSession)).rounds[0]?.n).toBe(1);
    expect((await loadJournal('s')).rounds).toEqual([]);
  }, 30_000);

  it('holds a critic that has already worked as long as a long run until its own journal records a complete round', async () => {
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    const helperSession = 's/helper/h-critic';
    // Each listing is of a folder that exists, so it is real work rather than a repeat of a failed call.
    await makeFolders(tmpDir, 'd', LONG_WORK_TURNS);
    const reads = Array.from({ length: LONG_WORK_TURNS }, (_, i) => turn({ toolCalls: [{ id: `c${i}`, name: 'list_files', input: { path: `d${i}` } }] }));
    const verdict = turn({ toolCalls: [{ id: 'v1', name: 'record_verdict', input: { verdict: 'pass' } }] });
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      call += 1;
      if (call > LONG_WORK_TURNS + 1) {
        await changeJournal(helperSession, (journal) => {
          const round = journal.rounds.at(-1);
          if (round) {
            round.decision = 'complete';
            round.decisionNote = 'Round 1 passed.';
          }
        });
      }
      return turn(call <= LONG_WORK_TURNS ? reads[call - 1]! : verdict);
    });
    const ctx = {
      root: tmpDir, runId: 'run-help-critic-journal', projectId: 'p', sessionId: 's', journalId: helperSession, autonomy: 'full_access_local', isSubagent: true,
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help-critic-journal'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: review the work');
    const result = await loop.run(ctx, {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(10, LONG_WORK_TURNS + 12),
      task: 'review',
      requireCompletionCall: true,
      finalTool: { name: 'record_verdict', done: () => ctx.recordedVerdict !== undefined, note: 'Record your verdict now.', report: () => 'Verdict: pass.' },
    });
    const held = loop.messages.flatMap((message) => message.toolResults ?? []).map((item) => item.content).filter((text) => /Cannot record a verdict yet/.test(text));
    expect(held.length).toBeGreaterThanOrEqual(1);
    expect(result.success).toBe(true);
    expect(ctx.recordedVerdict?.status).toBe('pass');
    expect((await loadJournal(helperSession)).rounds[0]?.n).toBe(1);
    expect((await loadJournal('s')).rounds).toEqual([]);
  }, 30_000);

  it('holds a reviewer that has already worked as long as a long run until its own journal records a complete round', async () => {
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    const helperSession = 's/helper/h-review';
    // Each listing is of a folder that exists, so it is real work rather than a repeat of a failed call.
    await makeFolders(tmpDir, 'd', LONG_WORK_TURNS);
    const reads = Array.from({ length: LONG_WORK_TURNS }, (_, i) => turn({ toolCalls: [{ id: `r${i}`, name: 'list_files', input: { path: `d${i}` } }] }));
    const report = turn({ toolCalls: [{ id: 'f1', name: 'report_findings', input: { findings: [] } }] });
    let call = 0;
    mockedTurn.mockImplementation(async () => {
      call += 1;
      if (call > LONG_WORK_TURNS + 1) {
        await changeJournal(helperSession, (journal) => {
          const round = journal.rounds.at(-1);
          if (round) {
            round.decision = 'complete';
            round.decisionNote = 'Round 1 passed.';
          }
        });
      }
      return turn(call <= LONG_WORK_TURNS ? reads[call - 1]! : report);
    });
    const ctx = {
      root: tmpDir, runId: 'run-help-review-journal', projectId: 'p', sessionId: 's', journalId: helperSession, autonomy: 'full_access_local', isSubagent: true,
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help-review-journal'),
      review: {},
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: review the change');
    const result = await loop.run(ctx, {
      session: { id: 'openai', model: 'test', apiKey: '' },
      budget: new ToolBudget(10, LONG_WORK_TURNS + 12),
      task: 'review',
      requireCompletionCall: true,
      finalTool: { name: 'report_findings', done: () => ctx.review?.findings !== undefined, note: 'Report your findings now.', report: () => 'No findings.' },
    });
    const held = loop.messages.flatMap((message) => message.toolResults ?? []).map((item) => item.content).filter((text) => /Cannot finish this review yet/.test(text));
    expect(held.length).toBeGreaterThanOrEqual(1);
    expect(result.success).toBe(true);
    expect(ctx.review?.findings).toEqual([]);
    expect((await loadJournal(helperSession)).rounds[0]?.n).toBe(1);
    expect((await loadJournal('s')).rounds).toEqual([]);
  }, 30_000);

  it('does not open a helper journal when the helper cannot run a command', async () => {
    await writeFile(path.join(tmpDir, 'README.md'), '# x\n', 'utf8');
    const helperSession = 's/helper/h-read';
    // Each listing is of a folder that exists, so it is real work rather than a repeat of a failed call.
    await makeFolders(tmpDir, 'd', LONG_WORK_TURNS);
    const reads = Array.from({ length: LONG_WORK_TURNS }, (_, i) => turn({ toolCalls: [{ id: `e${i}`, name: 'list_files', input: { path: `d${i}` } }] }));
    const finish = turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, summary: 'Read the tree.' } }] });
    let call = 0;
    mockedTurn.mockImplementation(async () => turn(call++ < LONG_WORK_TURNS ? reads[call - 1]! : finish));
    const ctx = {
      root: tmpDir, runId: 'run-help-read-journal', projectId: 'p', sessionId: 's', journalId: helperSession, autonomy: 'full_access_local', isSubagent: true,
      allowedToolNames: new Set(['list_files', 'attempt_completion', 'loop_journal']),
      emit: (_event: AgentSSEEvent) => {}, emitRuntime: async () => {},
      ledger: new Map(), proposedFiles: new Set(), proposedLedger: new Map(), editFailures: new Map(), readFiles: new Set(), artifacts: new Map(), checkpoints: [],
      registry: createDefaultToolRegistry(), permission: new PermissionManager(), terminal: new TerminalRunner(), todoBoard: new TodoBoard('run-help-read-journal'),
    } as unknown as CodeAgentContext;
    const loop = new CodeAgentLoop();
    loop.seed('System contract.', 'Task: read the tree');
    const result = await loop.run(ctx, { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, LONG_WORK_TURNS + 12), task: 'read', requireCompletionCall: true });
    expect(result.success).toBe(true);
    expect((await loadJournal(helperSession)).rounds).toEqual([]);
    expect((await loadJournal('s')).rounds).toEqual([]);
  }, 30_000);
});

describe('a successful completion while the task list has open items', () => {
  const todos = turn({ toolCalls: [{ id: 't1', name: 'todo_write', input: { todos: [{ text: 'Write SPEC.md' }, { text: 'Add tests for score.js' }] } }] });
  const complete = turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Wrote SPEC.md.' } }] });
  const OPEN = /your task list still has open items/;

  it('is held once with the open items, whatever the request said', async () => {
    const { results, calls } = await run([todos, complete, complete]);
    const held = results.filter((text) => OPEN.test(text));
    expect(held).toHaveLength(1);
    expect(held[0]).toMatch(/Add tests for score\.js/);
  });

  it('is not held when every item is done', async () => {
    const done = turn({ toolCalls: [{ id: 't2', name: 'todo_write', input: { todos: [{ text: 'Write SPEC.md', done: true }] } }] });
    const { results } = await run([done, complete]);
    expect(results.some((text) => OPEN.test(text))).toBe(false);
  });
});

// 31 Dec 2026: a free model fixed the bug, passed the tests and finished with completedOriginalRequest: true and a summary, with no
// success field. The person read "Not verified: The agent says part of the task is not done", which it had not said, and every finish
// check was skipped, since each runs for a success only.
describe('a finish call that leaves success out', () => {
  const create = turn({ toolCalls: [{ id: 'c1', name: 'create_files', input: { files: [{ path: 'SPEC.md', content: '# Spec\n' }] } }] });
  const finish = (id: string, input: Record<string, unknown>) => turn({ toolCalls: [{ id, name: 'attempt_completion', input }] });

  it('is a success when it says the whole request is complete', async () => {
    const { success, summary, calls } = await run([create, finish('d1', { completedOriginalRequest: true, summary: 'Wrote SPEC.md.' })]);
    expect({ success, summary, calls }).toEqual({ success: true, summary: 'Wrote SPEC.md.', calls: 2 });
  });

  it('is asked once, after changes, whether it is done when it says neither', async () => {
    const { success, results, calls } = await run([create, finish('d1', { summary: 'Wrote SPEC.md.' }), finish('d2', { success: true, completedOriginalRequest: true, summary: 'Wrote SPEC.md.' })]);
    expect(results.filter((text) => /did not say whether the task is done/.test(text))).toHaveLength(1);
    expect({ success, calls }).toEqual({ success: true, calls: 3 });
  });

  it('is not a success when it still does not say', async () => {
    const { success, calls } = await run([create, finish('d1', { summary: 'Wrote SPEC.md.' }), finish('d2', { summary: 'Wrote SPEC.md.' })]);
    expect({ success, calls }).toEqual({ success: false, calls: 3 });
  });

  // 2 Jan 2027, live helper (v3f run 5 and the h1 record): the helper had made its change and its check had passed, then it sent
  // {"success":false} with no summary. The run ended as "Task could not be completed." with no reason, and the lead had to continue it.
  it('is sent back once for the blocker when it says success false and gives no summary', async () => {
    const { success, results, calls } = await run([create, finish('d1', { success: false }), finish('d2', { success: true, completedOriginalRequest: true, summary: 'Wrote SPEC.md.' })]);
    expect(results.filter((text) => /gives no summary/.test(text))).toHaveLength(1);
    expect({ success, calls }).toEqual({ success: true, calls: 3 });
  });

  it('is a failure when it still gives no summary after being sent back once', async () => {
    const { success, results, calls } = await run([create, finish('d1', { success: false }), finish('d2', { success: false })]);
    expect(results.filter((text) => /gives no summary/.test(text))).toHaveLength(1);
    expect({ success, calls }).toEqual({ success: false, calls: 3 });
  });

  it('stays a failure when it says so, whatever the other field says', async () => {
    const { success, calls } = await run([create, finish('d1', { success: false, completedOriginalRequest: true, summary: 'The build is still broken.' })]);
    expect({ success, calls }).toEqual({ success: false, calls: 2 });
  });
});

// @vitest-environment node
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { finishCancelled } from '../run/shared';
import { finishPlan } from '../run/planMode';
import { CodeAgentLoop } from '../codeAgentLoop';
import { ToolBudget } from '../toolBudget';
import type { CodeAgentContext, LedgerEntry } from '../toolExecutor';
import { createDefaultToolRegistry } from '../toolRegistry';
import { PermissionManager } from '../permissionManager';
import { TerminalRunner } from '../terminalRunner';
import { pausedPlanPrompt, savePausedPlanThread } from '../planThreadStore';
import { saveSessionThread, loadSessionThread } from '../sessionThreadStore';
import { buildWorkState } from '../compactionEngine';
import { askClarifyingQuestions, parseClarifyingQuestion, writePlanArtifactTool } from '../tools/planTools';
import type { ToolHost } from '../tools/host';
import { REQUIRED_PLAN_SECTIONS } from '../planningEngine';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import { alreadyRead } from './alreadyRead';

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

// The setup file points the plan-thread store at a shared folder. These tests store threads under the
// scratch project instead, so clear the override for the duration of each test and restore it after.
let previousPlanDir: string | undefined;
let scratch: string;

beforeEach(async () => {
  mockedTurn.mockReset();
  previousPlanDir = process.env.CODE_SPACE_PLAN_THREAD_DIR;
  delete process.env.CODE_SPACE_PLAN_THREAD_DIR;
  scratch = await mkdtemp(path.join(process.cwd(), '.tmp-audit-b-'));
});

afterEach(async () => {
  if (previousPlanDir !== undefined) process.env.CODE_SPACE_PLAN_THREAD_DIR = previousPlanDir;
  await rm(scratch, { recursive: true, force: true });
});

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

const user = (content: string) => ({ role: 'user' as const, content });
const assistant = (content: string) => ({ role: 'assistant' as const, content });

function loopContext(events: AgentSSEEvent[]): CodeAgentContext {
  return {
    root: scratch,
    runId: 'run-b',
    projectId: 'proj-b',
    sessionId: 'sess-b',
    autonomy: 'auto_safe_tools',
    emit: (event: AgentSSEEvent) => {
      events.push(event);
    },
    emitRuntime: async () => {},
    ledger: new Map(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: alreadyRead(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
  } as unknown as CodeAgentContext;
}

describe('CL-8: cancel summary does not promise a rewind without a checkpoint', () => {
  // Pins: a stopped run whose revert checkpoint could not be saved must not tell the user to rewind.
  // Bug: the summary always said "rewind to restore them", even when no checkpoint existed.
  it('CL-8: a stopped run with no saved rewind point does not promise a rewind', async () => {
    // Root "/" is refused by the checkpoint path guard, so the checkpoint fails and is swallowed.
    const ctx = {
      root: '/',
      runId: 'run-cl8',
      projectId: 'proj',
      ledger: new Map([['src.ts', { existedBefore: true, beforeContent: 'a', afterContent: 'b' } as unknown as LedgerEntry]]),
    } as unknown as CodeAgentContext;
    const types: string[] = [];
    const done: Array<{ summary?: string }> = [];
    await finishCancelled(
      ctx,
      (event) => {
        done.push(event as { summary?: string });
      },
      async (type) => {
        types.push(type);
      },
    );
    expect(types).toEqual(['run.cancelled']);
    expect(done[0]?.summary).toMatch(/no rewind point could be saved/);
    expect(done[0]?.summary).not.toMatch(/rewind to restore/);
  });

  it('CL-8: a stopped run with a saved rewind point still offers the rewind', async () => {
    const root = path.join(scratch, 'project');
    await mkdir(root);
    const ctx = {
      root,
      runId: 'run-cl8b',
      onCheckpoint: async () => undefined,
      projectId: 'proj',
      ledger: new Map([['src.ts', { existedBefore: true, beforeContent: 'a', afterContent: 'b' } as unknown as LedgerEntry]]),
    } as unknown as CodeAgentContext;
    const done: Array<{ summary?: string }> = [];
    await finishCancelled(
      ctx,
      (event) => {
        done.push(event as { summary?: string });
      },
      async () => {},
    );
    expect(done[0]?.summary).toMatch(/rewind to restore them/);
  });
});

describe('GM-7: whitespace-only completion summary is treated as empty', () => {
  // Pins: a completion whose summary is only spaces gets the default text, not the spaces.
  // Bug: the raw "   " was kept as the summary, so the user saw a blank answer.
  it('GM-7: a whitespace-only completion summary is treated as empty', async () => {
    // The first is sent back for a reason; a second one without a reason ends the run with the fallback words.
    for (const id of ['t1', 't2']) {
      mockedTurn.mockResolvedValueOnce(turn({
        stopReason: 'end_turn',
        toolCalls: [{ id, name: 'attempt_completion', input: { success: false, summary: '   \n\t ' } }],
      }));
    }
    const events: AgentSSEEvent[] = [];
    const loop = new CodeAgentLoop();
    loop.seed('system', 'Do something');
    const result = await loop.run(loopContext(events), { session: { id: 'openai', model: 'test', apiKey: '' }, budget: new ToolBudget(10, 40) });
    expect(result.completed).toBe(true);
    expect(result.summary).toBe('Task could not be completed.');
  });
});

describe('MC-6: an oversized session save keeps the latest conversation, not a stale one', () => {
  // Pins: when a thread is still over the cap after clipping, it is saved whole. Removing it, or keeping the previous save,
  // resumed a conversation without its latest turns; a run that lasts days must lose nothing (G9).
  it('MC-6: a save over the cap replaces the previous saved thread instead of leaving it to load', async () => {
    const previousDir = process.env.CODE_SPACE_SESSION_THREAD_DIR;
    process.env.CODE_SPACE_SESSION_THREAD_DIR = path.join(scratch, 'session-threads');
    try {
      const root = path.join(scratch, 'project');
      await saveSessionThread({ sessionId: 's-mc6', root, messages: [user('first request'), assistant('done')], savedAt: Date.now(), turns: 1 });
      expect(await loadSessionThread('s-mc6', root)).not.toBeNull();

      // Tiny messages that clipping cannot shrink: the body stays over the 6 MB cap.
      const huge = Array.from({ length: 300_000 }, () => user('m'));
      await saveSessionThread({ sessionId: 's-mc6', root, messages: huge, savedAt: Date.now(), turns: 2 });
      expect((await loadSessionThread('s-mc6', root))?.messages.length).toBe(300_000);
    } finally {
      if (previousDir === undefined) delete process.env.CODE_SPACE_SESSION_THREAD_DIR;
      else process.env.CODE_SPACE_SESSION_THREAD_DIR = previousDir;
    }
  }, 60_000);
});

describe('MC-8: who wrote a message is recorded, not read from its wording', () => {
  it('keeps every message a person wrote, however it starts', () => {
    const texts = ['Steering: keep the tests green', 'Todo board:\n- [ ] ship', 'Constitution (verbatim reload) is a heading I want'];
    const state = buildWorkState([user('the brief'), ...texts.map((text) => user(text))]);
    expect(state.userMessages).toEqual(texts.map((text) => text.replace(/\s+/g, ' ')));
  });

  it('drops what the harness wrote, however it reads', () => {
    const state = buildWorkState([
      user('the brief'),
      { role: 'user', content: 'Spend is past 70%. Finish with the smallest remaining change.', harness: 'note' },
      { role: 'user', content: 'Todo board:\n- [ ] ship', harness: 'reload' },
      user('a real follow-up'),
    ]);
    expect(state.userMessages).toEqual(['a real follow-up']);
  });
});

describe('AU-3: an answer to a paused plan sent outside Plan mode is refused', () => {
  // Pins: a "Plan clarification answers:" message in Code mode is refused with a pointer to Plan mode,
  // and the paused plan is left in place.
  // Bug: the answers started a fresh run and the paused plan was neither resumed nor cleared.
  it('AU-3: the answer is refused outside Plan mode and the paused thread is kept', async () => {
    const root = path.join(scratch, 'project');
    await mkdir(root);
    await savePausedPlanThread({
      sessionId: 's-au3',
      prompt: 'plan the billing export',
      messages: [user('plan the billing export')],
      savedAt: Date.now(),
      root,
    });
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(
      {
        sessionId: 's-au3',
        projectRoot: root,
        projectName: 'demo',
        messages: [user('Plan clarification answers:\n\n1. CSV')],
        mode: 'code',
        model: 'test',
        providerId: 'openai',
        apiKey: '',
        openTabs: [],
        toolBudget: 20,
        autonomy: 'auto_safe_tools',
        attachments: [],
      } as never,
      (event) => {
        events.push(event);
      },
    );
    expect(mockedTurn).not.toHaveBeenCalled();
    expect(events.some((event) => event.type === 'agent_error' && /Switch to Plan mode/.test(String((event as { message?: string }).message)))).toBe(true);
    expect(await pausedPlanPrompt('s-au3', root)).toBe('plan the billing export');
  });
});

describe('AU-4: the answer marker is matched as a prefix', () => {
  // Pins: a message that only mentions the answer marker mid-text is not treated as the answers.
  // Bug: an `includes` test read any mention as an answer and pulled it into the planning seed.
  it('AU-4: a message that only mentions the marker mid-text is not sent as answers', async () => {
    mockedTurn.mockResolvedValue(turn({ stopReason: 'end_turn', text: 'Noted.' }));
    const root = path.join(scratch, 'project');
    await mkdir(root);
    const events: AgentSSEEvent[] = [];
    const request = {
      sessionId: 's-au4',
      projectRoot: root,
      projectName: 'demo',
      messages: [user('plan the billing export'), user('Please reword the sentence that says Plan clarification answers: here')],
      mode: 'plan',
      model: 'test',
      providerId: 'openai',
      apiKey: 'test-key',
      openTabs: [],
      toolBudget: 20,
      autonomy: 'auto_safe_tools',
      attachments: [],
    } as never;
    await finishPlan(
      new AgentRuntime(),
      request,
      root,
      'plan the billing export',
      { files: [] } as never,
      [],
      (event) => {
        events.push(event);
      },
      async () => {},
      'run-au4',
      [],
      [],
      { status: "sufficient", confidence: "high", score: 100, blockers: [], warnings: [], requiredEvidence: [], recommendedRecall: [] } as never,
      { entries: [], recommendedFiles: [], budget: { usedChars: 0, budgetChars: 40_000 } },
    );
    const sent = JSON.stringify(mockedTurn.mock.calls.map((call) => call[1] ?? call));
    expect(sent).not.toContain('reword the sentence');
  });
});

describe('AU-5: an expired paused plan thread is removed when read', () => {
  // Pins: an expired paused plan is deleted on read, not kept forever.
  // Bug: expired threads were only deleted when answered, so they stayed on disk indefinitely.
  it('AU-5: an expired paused plan thread is removed when read', async () => {
    const root = path.join(scratch, 'project');
    await mkdir(root);
    const day = 24 * 60 * 60_000;
    await savePausedPlanThread({
      sessionId: 's-au5',
      prompt: 'old plan',
      messages: [user('old plan')],
      savedAt: Date.now() - day - 60_000,
      root,
    });
    const file = path.join(root, '.agent', 'plan-threads', 's-au5.json');
    await expect(stat(file)).resolves.toBeTruthy();
    expect(await pausedPlanPrompt('s-au5', root)).toBeNull();
    await expect(stat(file)).rejects.toThrow();
  });
});

describe('AU-7: a second clarifying question set in one turn is refused', () => {
  // Pins: the first question set survives a second ask_clarifying_questions call in the same turn.
  // Bug: the second call replaced the first set, so the user never saw the first questions.
  it('AU-7: a second ask in one turn is refused and the first set is kept', () => {
    const ctx = { runId: 'run-au7' } as unknown as CodeAgentContext;
    const host = {} as unknown as ToolHost;
    const ask = (question: string) => ({
      id: 'c',
      name: 'ask_clarifying_questions',
      input: { questions: [{ question, options: [{ label: 'CSV' }, { label: 'JSON' }] }] },
    });
    const first = askClarifyingQuestions(host, ask('Which format?'), ctx);
    expect(first.isError).toBeFalsy();
    const second = askClarifyingQuestions(host, ask('Which region?'), ctx);
    expect(second.isError).toBe(true);
    expect(second.content).toMatch(/already recorded in this turn/);
    expect(ctx.planClarification?.questions[0]?.question).toBe('Which format?');
  });
});

describe('AU-8: whitespace-only questions are rejected', () => {
  // Pins: a question that is only spaces is treated as no question and is refused.
  // Bug: the untrimmed spaces passed validation and an empty question reached the user.
  it('AU-8: a whitespace-only question is trimmed and rejected', () => {
    const ctx = { runId: 'run-au8' } as unknown as CodeAgentContext;
    const result = askClarifyingQuestions(
      {} as unknown as ToolHost,
      { id: 'c', name: 'ask_clarifying_questions', input: { questions: [{ question: '   \t ', options: [{ label: 'A' }, { label: 'B' }] }] } },
      ctx,
    );
    expect(result.isError).toBe(true);
    expect(result.content).toMatch(/Question 1 has no question text/);
    expect(ctx.planClarification).toBeUndefined();
  });

  it('AU-8: a real question is stored trimmed', () => {
    expect(parseClarifyingQuestion({ question: '  Which format?  ', options: [{ label: 'CSV' }, { label: 'JSON' }] }, 'id').question).toBe('Which format?');
  });
});

describe('PL-1: a plan with no files read is not marked ready', () => {
  // Pins: a plan that names no inspected file is recorded for review, never ready.
  // Bug: a plan with zero files read and a validation command was marked ready.
  const planWithValidation = [
    '# Plan: billing export',
    '',
    ...REQUIRED_PLAN_SECTIONS.map((section) =>
      section.startsWith('Validation') ? `## ${section}\n- run \`npx vitest run\`` : `## ${section}\n- detail grounded in src.ts`,
    ),
  ].join('\n');

  it('PL-1: a plan finalised with zero files read is recorded for review', () => {
    const ctx = { runId: 'run-pl1' } as unknown as CodeAgentContext;
    writePlanArtifactTool({} as unknown as ToolHost, { id: 'p', name: 'write_plan_artifact', input: { planMarkdown: planWithValidation, inspectedFiles: [] } }, ctx);
    expect(ctx.planArtifactRequest?.status).toBe('needs_review');
  });

  it('PL-1: the same plan is ready once it names the files it read', () => {
    const ctx = { runId: 'run-pl1b' } as unknown as CodeAgentContext;
    writePlanArtifactTool({} as unknown as ToolHost, { id: 'p', name: 'write_plan_artifact', input: { planMarkdown: planWithValidation, inspectedFiles: ['src.ts'], validationCommands: ['npx vitest run'] } }, ctx);
    expect(ctx.planArtifactRequest?.status).toBe('ready');
  });
});

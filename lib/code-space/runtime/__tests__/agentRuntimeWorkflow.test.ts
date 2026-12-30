import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime, runtimeSourceFingerprintForTests } from '../agentRuntime';
import { PlanningEngine, REQUIRED_PLAN_SECTIONS, sanitizePlanMarkdown } from '../planningEngine';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// The model's replies here are a fixed list, with none for the question whether the person asked for a change. They did.
vi.mock('@/lib/code-space/runtime/changeAsked', () => ({ changeJudge: () => ({ begin: () => {}, wanted: async () => true, answered: async () => false }) }));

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

function turn(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial };
}

const PLAN_MARKDOWN = ['# Plan: model-authored', '', ...REQUIRED_PLAN_SECTIONS.map((section) => `## ${section}\n- detail grounded in app.ts`)].join('\n');
const PLAN_MARKDOWN_MISSING_NEW_FILES = ['# Plan: missing section', '', ...REQUIRED_PLAN_SECTIONS.filter((section) => section !== 'New Implementations').map((section) => `## ${section}\n- detail grounded in app.ts`)].join('\n');

let tmpDir: string | null = null;

beforeEach(() => {
  mockedTurn.mockReset();
  mockedTurn.mockClear();
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_BASE_URL;
});

afterEach(async () => {
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_BASE_URL;
  if (tmpDir) {
    await rm(tmpDir, { recursive: true, force: true });
    tmpDir = null;
  }
});

describe('AgentRuntime workflow contracts', () => {
  it('keeps ask mode read-only and avoids dummy internal workflow language', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-ask-'));
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }), 'utf8');
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const answer = 42;\n', 'utf8');
    const before = await readFile(path.join(tmpDir, 'src.ts'), 'utf8');
    const events: AgentSSEEvent[] = [];

    await new AgentRuntime().run(
      {
        sessionId: 's1',
        projectRoot: tmpDir,
        projectName: 'demo',
        messages: [{ role: 'user', content: 'What does answer do in src.ts?' }],
        mode: 'ask',
        model: 'test',
        providerId: 'openai',
        apiKey: '',
        openTabs: [],
        autonomy: 'auto_safe_tools',
        attachments: [{ kind: 'file', relativePath: 'src.ts', displayName: 'src.ts' }],
      },
      (event) => {
        events.push(event);
      },
    );

    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe(before);
    expect(events.some((event) => event.type === 'diff_proposed' || event.type === 'file_applied')).toBe(false);
    const final = events.find((event) => event.type === 'agent_done');
    expect(final?.summary).not.toMatch(/Reviewed \d+ files|Visible workflow|Repository map|Validation available/i);
  }, 60_000);

  it('code mode emits a review diff, then validates and completes after the supervisor verdict', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-code-auto-'));
    await writeFile(
      path.join(tmpDir, 'package.json'),
      JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }),
      'utf8',
    );
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const answer = 1;\n', 'utf8');

    // The independent check asks for the points of the request first. Nothing it could call is asked for here, so it says so; the
    // other turns are the agent's, in order.
    const script: AssistantTurn[] = [
      turn({ toolCalls: [{ id: 't0', name: 'declare_work', input: { kind: 'other' } }, { id: 't1', name: 'read_file', input: { path: 'src.ts' } }] }),
      turn({
        toolCalls: [{
          id: 't2',
          name: 'edit_file',
          input: { edits: [{ path: 'src.ts', search: 'export const answer = 1;', replace: 'export const answer = 2;', reason: 'Update answer.' }] },
        }],
      }),
      // The evidence gate holds a completion back until a check has passed since the last edit.
      turn({ toolCalls: [{ id: 't2b', name: 'run_command', input: { command: 'npm', args: ['test'], reason: 'Run the tests.' } }] }),
      turn({ toolCalls: [{ id: 't3', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Updated answer.' } }] }),
      turn({
        toolCalls: [{
          id: 't4',
          name: 'edit_file',
          input: { edits: [{ path: '.agent/tests/smoke.js', search: '', replace: 'console.log("smoke");\n', reason: 'Add focused smoke script.' }] },
        }],
      }),
      turn({
        toolCalls: [{ id: 't5', name: 'run_command', input: { command: 'node', args: ['.agent/tests/smoke.js'], reason: 'Run focused smoke script.' } }],
      }),
      turn({ toolCalls: [{ id: 't6', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Smoke script passed.' } }] })
    ];
    mockedTurn.mockImplementation(async (...args: unknown[]) => {
      const names = ((args[2] as Array<{ name: string }> | undefined) ?? []).map((tool) => tool.name);
      if (names.includes('points_to_check')) return turn({ toolCalls: [{ id: 'points', name: 'points_to_check', input: { points: [] } }] });
      return script.shift() ?? turn({ toolCalls: [{ id: 'done', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Done.' } }] });
    });

    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(
      {
        sessionId: 'session-code-auto',
        projectRoot: tmpDir,
        projectName: 'demo',
        messages: [{ role: 'user', content: 'Update answer in src.ts' }],
        mode: 'code',
        model: 'test',
        providerId: 'openai',
        apiKey: 'test-key',
        openTabs: ['src.ts'],
        autonomy: 'auto_safe_tools',
        attachments: [],
      },
      (event) => {
        events.push(event);
      },
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 0));

    const diffIndex = events.findIndex((event) => event.type === 'diff_confirmation_required');
    const validationIndex = events.findIndex((event) => event.type === 'validation_result');
    const doneIndex = events.findIndex((event) => event.type === 'agent_done');
    expect(diffIndex).toBeGreaterThanOrEqual(0);
    // Auto mode: the gate is a review notice, not a parked confirmation the UI must answer.
    expect((events[diffIndex] as { awaitingConfirmation?: boolean }).awaitingConfirmation).toBe(false);
    expect(validationIndex).toBeGreaterThan(diffIndex);
    expect(doneIndex).toBeGreaterThan(validationIndex);
    expect(events.some((event) => event.type === 'structured_event' && event.event.type === 'plan.updated' && (event.event.payload as { phase?: string }).phase === 'diff_review_emitted')).toBe(true);
    const verdicts = events.filter((event) => event.type === 'supervisor_verdict');
    expect(
      verdicts.some((event) => event.status === 'verified' && event.blockers.length === 0),
      JSON.stringify(verdicts),
    ).toBe(true);
    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toContain('answer = 2');
  }, 60_000);

  it('code mode does not let a run replace a file it has only been shown in outline', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-unread-'));
    const before = 'export function answer() {\n  return 42;\n}\n';
    await writeFile(path.join(tmpDir, 'src.ts'), before, 'utf8');
    process.env.OPENAI_API_KEY = 'test-key';
    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'create_files', input: { files: [{ path: 'src.ts', content: 'export {};\n', reason: 'Rewrite.' }] } }] }))
      .mockResolvedValue(turn({ toolCalls: [{ id: 't2', name: 'attempt_completion', input: { success: false, completedOriginalRequest: false, summary: 'Stopped.' } }] }));
    const events: AgentSSEEvent[] = [];

    await new AgentRuntime().run(
      { sessionId: 'session-unread', projectRoot: tmpDir, projectName: 'demo', messages: [{ role: 'user', content: 'Tidy src.ts' }], mode: 'code', model: 'test', providerId: 'openai', apiKey: '', openTabs: [], autonomy: 'auto_safe_tools', attachments: [] },
      (event) => {
        events.push(event);
      },
    );

    expect(await readFile(path.join(tmpDir, 'src.ts'), 'utf8')).toBe(before);
    expect(JSON.stringify(mockedTurn.mock.calls)).toContain('has not read it');
  }, 60_000);

  it('code mode continues one conversation per session, and drops it after a rewind', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-thread-'));
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: {} }), 'utf8');
    await writeFile(path.join(tmpDir, 'src.ts'), 'export const answer = 1;\n', 'utf8');
    const base = {
      sessionId: 'session-thread',
      projectRoot: tmpDir,
      projectName: 'demo',
      mode: 'code' as const,
      model: 'test',
      providerId: 'openai' as const,
      apiKey: 'test-key',
      openTabs: [],
      autonomy: 'auto_safe_tools' as const,
      attachments: [],
    };
    const answer = (text: string) =>
      turn({ toolCalls: [{ id: `done-${text}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: text } }] });
    const seenMessages = () => mockedTurn.mock.calls.map((call) => JSON.stringify(call[1]));

    mockedTurn.mockResolvedValue(answer('answer is 1'));
    await new AgentRuntime().run({ ...base, messages: [{ role: 'user', content: 'What is ZEBRA-ANSWER in src.ts?' }] }, () => {});
    mockedTurn.mockClear();

    await new AgentRuntime().run(
      {
        ...base,
        messages: [
          { role: 'user', content: 'What is ZEBRA-ANSWER in src.ts?' },
          { role: 'assistant', content: 'answer is 1' },
          { role: 'user', content: 'And double it?' },
        ],
      },
      () => {},
    );
    // The agent's own state lives outside the repository.
    await expect(stat(path.join(tmpDir, '.agent', 'runs'))).rejects.toThrow(/ENOENT/);
    const second = seenMessages()[0] ?? '';
    expect(second).toContain('ZEBRA-ANSWER');
    expect(second).toContain('And double it?');
    mockedTurn.mockClear();

    // Edit-and-resend of the first prompt: the client sends one user message again, so the thread is stale.
    await new AgentRuntime().run({ ...base, messages: [{ role: 'user', content: 'Explain src.ts' }] }, () => {});
    expect(seenMessages()[0] ?? '').not.toContain('ZEBRA-ANSWER');
  }, 60_000);

  it('code mode pauses on a question and continues the same thread with the answer', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-ask-user-'));
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: {} }), 'utf8');
    const base = {
      sessionId: 'session-ask-user',
      projectRoot: tmpDir,
      projectName: 'demo',
      mode: 'code' as const,
      model: 'test',
      providerId: 'openai' as const,
      apiKey: 'test-key',
      openTabs: [],
      autonomy: 'auto_safe_tools' as const,
      attachments: [],
    };
    // The first ask is held once against the person's message, so the model asks again.
    const ask = turn({
      toolCalls: [{
        id: 'q1',
        name: 'ask_clarifying_questions',
        input: { questions: [{ question: 'Which cache store?', header: 'Cache', options: [{ label: 'In memory' }, { label: 'Redis' }] }] },
      }],
    });
    mockedTurn.mockResolvedValueOnce(ask).mockResolvedValueOnce(ask);
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run({ ...base, messages: [{ role: 'user', content: 'Add caching.' }] }, (event) => {
      events.push(event);
    });
    expect(events.some((event) => event.type === 'clarifying_questions_created')).toBe(true);
    expect(events.find((event) => event.type === 'agent_done')).toBeTruthy();

    mockedTurn.mockReset();
    mockedTurn.mockResolvedValue(turn({ toolCalls: [{ id: 'd1', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'Nothing to cache yet.' } }] }));
    await new AgentRuntime().run(
      {
        ...base,
        messages: [
          { role: 'user', content: 'Add caching.' },
          { role: 'assistant', content: 'Pick an answer below.' },
          { role: 'user', content: 'Plan clarification answers:\n\n1. Which cache store?\nAnswer: In memory' },
        ],
      },
      () => {},
    );
    const thread = JSON.stringify(mockedTurn.mock.calls[0]?.[1] ?? []);
    expect(thread).toContain('Which cache store?');
    expect(thread).toContain('Answer: In memory');
  }, 60_000);

  it('plan mode requires a provider key and reports needs_review when none is configured', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-plan-nokey-'));
    await writeFile(path.join(tmpDir, 'app.ts'), 'export function run() { return true; }\n', 'utf8');
    const events: AgentSSEEvent[] = [];

    await new AgentRuntime().run(
      {
        sessionId: 'session-plan-nokey',
        projectRoot: tmpDir,
        projectName: 'demo',
        messages: [
          { role: 'user', content: 'Plan a runtime refactor for app.ts' },
          { role: 'user', content: 'Plan clarification answers: preserve the exported run API and validate with the detected test command.' },
        ],
        mode: 'plan',
        model: 'test',
        providerId: 'openai',
        apiKey: '',
        openTabs: ['app.ts'],
        autonomy: 'auto_safe_tools',
        attachments: [],
      },
      (event) => {
        events.push(event);
      },
    );

    expect(events.some((event) => event.type === 'plan_markdown_created')).toBe(false);
    expect(mockedTurn).not.toHaveBeenCalled();
    const done = events.find((event) => event.type === 'agent_done');
    expect(done?.summary).toMatch(/not configured|provider key/i);
  }, 60_000);

  it('plan mode authors the artifact via the LLM after reading evidence, staying read-only', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-plan-llm-'));
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' } }), 'utf8');
    await writeFile(path.join(tmpDir, 'app.ts'), 'export function run() { return true; }\n', 'utf8');

    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'app.ts' } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't2', name: 'write_plan_artifact', input: { planMarkdown: PLAN_MARKDOWN, summary: 'Refactor app.run', status: 'ready', inspectedFiles: ['app.ts'] } }] }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [] }));

    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(
      {
        sessionId: 'session-plan-llm',
        projectRoot: tmpDir,
        projectName: 'demo',
        messages: [
          { role: 'user', content: 'Plan a runtime refactor for app.ts' },
          { role: 'user', content: 'Plan clarification answers: preserve the exported run API and validate with the detected test command.' },
        ],
        mode: 'plan',
        model: 'test',
        providerId: 'openai',
        apiKey: 'test-key',
        openTabs: ['app.ts'],
        autonomy: 'auto_safe_tools',
        attachments: [],
      },
      (event) => {
        events.push(event);
      },
    );

    const planEvent = events.find((event) => event.type === 'plan_markdown_created');
    expect(planEvent?.filePath).toMatch(/^\.agent\/plans\/session-plan-llm-[0-9a-f]{12}\.md$/);
    expect(planEvent?.content).toBe(`${PLAN_MARKDOWN}\n`);
    expect(planEvent?.content).toContain('## Summary');
    // Read-only invariant: planning never proposes or applies file changes.
    expect(events.some((event) => event.type === 'diff_proposed' || event.type === 'file_applied')).toBe(false);
  }, 60_000);

  it('rejects model-authored plans that omit the new files and directories section', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-plan-new-files-required-'));
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }), 'utf8');
    await writeFile(path.join(tmpDir, 'app.ts'), 'export function run() { return true; }\n', 'utf8');

    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'write_plan_artifact', input: { planMarkdown: PLAN_MARKDOWN_MISSING_NEW_FILES, summary: 'Incomplete plan', status: 'ready', inspectedFiles: ['app.ts'] } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't2', name: 'write_plan_artifact', input: { planMarkdown: PLAN_MARKDOWN, summary: 'Complete plan', status: 'ready', inspectedFiles: ['app.ts'] } }] }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [] }));

    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(
      {
        sessionId: 'session-plan-new-files-required',
        projectRoot: tmpDir,
        projectName: 'demo',
        messages: [{ role: 'user', content: 'Plan a runtime refactor for app.ts' }],
        mode: 'plan',
        model: 'test',
        providerId: 'openai',
        apiKey: 'test-key',
        openTabs: ['app.ts'],
        autonomy: 'auto_safe_tools',
        attachments: [],
      },
      (event) => {
        events.push(event);
      },
    );

    const planEvent = events.find((event) => event.type === 'plan_markdown_created');
    expect(planEvent?.content).toContain('## New Implementations');
    expect(mockedTurn.mock.calls.length).toBeGreaterThanOrEqual(2);
  }, 60_000);

  it('plan mode pauses for LLM-authored high-level clarification after reading evidence', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-plan-clarify-'));
    await writeFile(path.join(tmpDir, 'app.ts'), 'export function run() { return true; }\n', 'utf8');

    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'read_file', input: { path: 'app.ts' } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't2', name: 'ask_clarifying_questions', input: { questions: [{ question: 'Should this refactor preserve the exported run API or introduce a new runtime entrypoint?', rationale: 'The selected boundary changes whether callers keep importing run or migrate to a new module.', options: [{ label: 'Preserve run API', description: 'Keep the existing exported function as the public boundary.' }, { label: 'New entrypoint', description: 'Introduce a replacement runtime boundary and plan caller migration.' }] }] } }] }))
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't3', name: 'ask_clarifying_questions', input: { questions: [{ question: 'Should this refactor preserve the exported run API or introduce a new runtime entrypoint?', rationale: 'The selected boundary changes whether callers keep importing run or migrate to a new module.', options: [{ label: 'Preserve run API', description: 'Keep the existing exported function as the public boundary.' }, { label: 'New entrypoint', description: 'Introduce a replacement runtime boundary and plan caller migration.' }] }] } }] }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [] }));

    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(
      {
        sessionId: 'session-plan-clarify',
        projectRoot: tmpDir,
        projectName: 'demo',
        messages: [{ role: 'user', content: 'Refactor app.ts somehow' }],
        mode: 'plan',
        model: 'test',
        providerId: 'openai',
        apiKey: 'test-key',
        openTabs: ['app.ts'],
        autonomy: 'auto_safe_tools',
        attachments: [],
      },
      (event) => {
        events.push(event);
      },
    );

    const clarify = events.find((event) => event.type === 'clarifying_questions_created');
    expect(clarify && clarify.type === 'clarifying_questions_created' ? clarify.questions[0]?.question : '').toMatch(/run API|entrypoint/i);
    expect(events.some((event) => event.type === 'plan_markdown_created')).toBe(false);
    // The run pauses as soon as questions are asked: no further model call (H10).
    expect(mockedTurn.mock.calls.length).toBe(3);
    expect(events.some((event) => event.type === 'structured_event' && event.event.type === 'file.read')).toBe(true);
  }, 60_000);

  it('does not synthesize clarification questions when the model can author a plan', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-plan-no-force-clarify-'));
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }), 'utf8');
    await writeFile(path.join(tmpDir, 'app.ts'), 'export function run() { return true; }\n', 'utf8');

    mockedTurn
      .mockResolvedValueOnce(turn({ toolCalls: [{ id: 't1', name: 'write_plan_artifact', input: { planMarkdown: PLAN_MARKDOWN, summary: 'Refactor app.run', status: 'ready', inspectedFiles: ['app.ts'] } }] }))
      .mockResolvedValueOnce(turn({ stopReason: 'end_turn', toolCalls: [] }));

    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(
      {
        sessionId: 'session-plan-no-force-clarify',
        projectRoot: tmpDir,
        projectName: 'demo',
        messages: [{ role: 'user', content: 'Plan a runtime refactor for app.ts' }],
        mode: 'plan',
        model: 'test',
        providerId: 'openai',
        apiKey: 'test-key',
        openTabs: ['app.ts'],
        autonomy: 'auto_safe_tools',
        attachments: [],
      },
      (event) => {
        events.push(event);
      },
    );

    expect(events.some((event) => event.type === 'clarifying_questions_created')).toBe(false);
    expect(events.some((event) => event.type === 'plan_markdown_created')).toBe(true);
  }, 60_000);

  it('always produces a previewable plan artifact after clarification even if the model never calls write_plan_artifact', async () => {
    tmpDir = await mkdtemp(path.join(process.cwd(), '.tmp-agent-runtime-plan-fallback-'));
    await writeFile(path.join(tmpDir, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }), 'utf8');
    await writeFile(path.join(tmpDir, 'app.ts'), 'export function run() { return true; }\n', 'utf8');

    // Model keeps answering in prose with no tool calls — it never finalizes the plan.
    mockedTurn.mockResolvedValue(turn({ stopReason: 'end_turn', text: 'Here is a plan...', toolCalls: [] }));

    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(
      {
        sessionId: 'session-plan-fallback',
        projectRoot: tmpDir,
        projectName: 'medbot',
        messages: [
          { role: 'user', content: 'Plan a refactor for app.ts' },
          { role: 'user', content: 'Plan clarification answers: preserve the exported run API and validate with the detected test command.' },
        ],
        mode: 'plan',
        model: 'test',
        providerId: 'openai',
        apiKey: 'test-key',
        openTabs: ['app.ts'],
        autonomy: 'auto_safe_tools',
        attachments: [],
      },
      (event) => {
        events.push(event);
      },
    );

    const planEvent = events.find((event) => event.type === 'plan_markdown_created');
    expect(planEvent?.filePath).toMatch(/^\.agent\/plans\/session-plan-fallback-[0-9a-f]{12}\.md$/);
    expect(planEvent?.content).toContain('## Summary');
    expect(planEvent?.content).toContain('## New Implementations');
    // The escalation pushed the model to finalize before falling back.
    expect(mockedTurn.mock.calls.length).toBeGreaterThan(1);
    const done = events.find((event) => event.type === 'agent_done');
    expect(done?.filesChanged?.some((file) => /^\.agent\/plans\/session-plan-fallback-[0-9a-f]{12}\.md$/.test(file))).toBe(true);
  }, 60_000);

  it('keeps private runbook diagnostics out of deterministic plan artifacts', () => {
    const content = new PlanningEngine().buildPlanArtifact({
      projectName: 'demo',
      prompt: 'Plan a runtime refactor for app.ts',
      validationCommands: [],
      context: {
        filesConsidered: 1,
        files: [],
        selectedFiles: [],
        omittedRelevantCandidates: ['app.ts', 'app.test.ts'],
        terms: [],
        dependencyEdges: [],
        testCandidates: [],
        validationCandidates: [],
        missingContextWarnings: ['No tests loaded yet.'],
        confidence: 'low',
      },
    });

    expect(content).toContain('## Repository Evidence Reviewed');
    expect(content).toContain('## New Implementations');
    for (const hiddenText of [
      '## Context Sufficiency Gate',
      'Status: needs_recall',
      'Status: ready',
      'Remaining blocker surfaces',
      '## Current-State Diagnosis to Verify',
      'Diagnosis Checks Before Editing Code',
      '## Target Design Direction',
      '## Safety and Change Control',
      '## Repair Policy',
      'Repair Plan',
      'Implementation Policy for the Next Code Run',
      '## Definition of Done',
      '## Final Response Format',
      'Final Response Format for the Implementation Run',
      '## Candidate Approaches and Recommendation',
      'Approach 1',
      'Approach A',
    ]) {
      expect(content).not.toContain(hiddenText);
    }
  });

  it('deterministic scratch-project plans require a creation manifest', () => {
    const content = new PlanningEngine().buildPlanArtifact({
      projectName: 'demo',
      prompt: 'Build a small TypeScript project from scratch',
      validationCommands: [],
      context: {
        filesConsidered: 0,
        files: [],
        selectedFiles: [],
        omittedRelevantCandidates: [],
        terms: [],
        dependencyEdges: [],
        testCandidates: [],
        validationCandidates: [],
        missingContextWarnings: [],
        confidence: 'medium',
      },
    });

    expect(content).toContain('## New Implementations');
    expect(content).toContain('create_files');
    expect(content).toContain('create_directory');
  });

  it('drops hidden sections by their heading, and keeps the model\'s own lines elsewhere (keyword-gate audit #9)', () => {
    const content = sanitizePlanMarkdown([
      '# Plan',
      '',
      '## Summary',
      '- Request: demo',
      '- Status: ready',
      '',
      '## Candidate Approaches and Recommendation',
      '- Approach 1: do the small thing',
      '- Approach 2: do the big thing',
      '',
      '## Implementation Milestones',
      '- Keep this milestone.',
    ].join('\n'));

    expect(content).toContain('## Summary');
    expect(content).toContain('## Implementation Milestones');
    expect(content).toContain('- Status: ready');
    expect(content).not.toContain('Candidate Approaches');
    expect(content).not.toContain('Approach 1');
  });

  it('exposes a stable runtime fingerprint for route delegation tests', () => {
    expect(runtimeSourceFingerprintForTests()).toHaveLength(64);
  });
});

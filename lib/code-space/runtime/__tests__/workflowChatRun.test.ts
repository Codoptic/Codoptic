// @vitest-environment node
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AssistantTurn } from '@/lib/agent/providers';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { AgentRuntime } from '../agentRuntime';
import { workflowRunsDir } from '../workflows/workflowChat';
import { loadRun } from '../workflows/workflowStore';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';

// A run started from chat with `/research-question`: the real helper runner runs each step, and a fake model answers
// every helper turn. Nothing reaches a real provider.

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

let project: string;
let stateDir: string;
let savedState: string | undefined;
beforeEach(async () => {
  mockedTurn.mockReset();
  project = await mkdtemp(path.join(process.cwd(), '.tmp-wf-chat-'));
  await writeFile(path.join(project, 'auth.ts'), 'export const token = 1;\n', 'utf8');
  stateDir = await mkdtemp(path.join(process.cwd(), '.tmp-wf-state-'));
  savedState = process.env.CODOPTIC_STATE_DIR;
  process.env.CODOPTIC_STATE_DIR = stateDir;
});
afterEach(async () => {
  if (savedState === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = savedState;
  await rm(project, { recursive: true, force: true });
  await rm(stateDir, { recursive: true, force: true });
});

function request(content: string) {
  return {
    sessionId: 'wf-chat-session',
    projectRoot: project,
    projectName: 'wf-chat',
    messages: [{ role: 'user' as const, content }],
    model: 'fake-model',
    providerId: 'openai' as const,
    apiKey: 'sk-test-not-real',
    openTabs: [],
    mode: 'code' as const,
    autonomy: 'full_access_local' as const,
    attachments: [],
  };
}

/** The fake model: each helper finishes with attempt_completion; the claim checker answers PASS. Anything else is plain text. */
function fakeModel(onStep?: (step: string) => void) {
  mockedTurn.mockImplementation(async (...args: unknown[]) => {
    const text = JSON.stringify(args);
    const step = /Workflow step \\"([a-z-]+)\\"/.exec(text)?.[1];
    if (step) onStep?.(step);
    if (text.includes('Check a result of a workflow')) {
      return turnOf({ text: 'PASS', toolCalls: [{ id: 'v', name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary: 'PASS' } }] });
    }
    if (step) {
      const summary = step === 'gather' ? 'auth.ts:1 defines token' : step === 'write-up' ? 'Tokens come from auth.ts.' : `${step} done`;
      return turnOf({ text: '', toolCalls: [{ id: `h-${step}`, name: 'attempt_completion', input: { success: true, completedOriginalRequest: true, summary } }] });
    }
    return turnOf({ text: 'ok', toolCalls: [] });
  });
}

function turnOf(partial: Partial<AssistantTurn>): AssistantTurn {
  return { text: '', toolCalls: [], stopReason: 'tool_use', ...partial } as AssistantTurn;
}

describe('a saved workflow started from chat', () => {
  it('runs /research-question end to end with real helpers, saves each step, and ends with the final message', async () => {
    fakeModel();
    const events: AgentSSEEvent[] = [];
    await new AgentRuntime().run(request('/research-question where are tokens issued'), (event) => { events.push(event); });

    const runtimeTypes = events.filter((event) => event.type === 'structured_event').map((event) => (event as { event: { type: string; payload: unknown } }).event);
    const types = runtimeTypes.map((event) => event.type);
    expect(types).toEqual(expect.arrayContaining(['workflow.started', 'workflow.step', 'workflow.finished', 'run.completed']));
    expect(types.indexOf('workflow.started')).toBeLessThan(types.indexOf('workflow.finished'));
    const steps = runtimeTypes.filter((event) => event.type === 'workflow.step').map((event) => event.payload as { node: string; state: string });
    expect(steps.filter((step) => step.state === 'done').map((step) => step.node)).toEqual(['gather', 'write-up', 'check-claims']);
    const finished = runtimeTypes.find((event) => event.type === 'workflow.finished')!.payload as { status: string; workflowRunId: string };
    expect(finished.status).toBe('done');

    const saved = loadRun(workflowRunsDir(project), finished.workflowRunId);
    expect(saved?.run.status).toBe('done');
    expect([...saved!.nodes.keys()].sort()).toEqual(['check-claims', 'gather', 'write-up']);

    const final = events.filter((event) => event.type === 'agent_done').at(-1) as { summary: string };
    expect(final.summary).toContain('Workflow /research-question: done.');
    expect(final.summary).toContain(`Run id: ${finished.workflowRunId}.`);
    expect(mockedTurn.mock.calls.some((args) => JSON.stringify(args).includes('Workflow step'))).toBe(true);
  }, 60_000);

  it('a missing input asks one question and ends the run; the next message fills it and the run starts', async () => {
    fakeModel();
    const first: AgentSSEEvent[] = [];
    await new AgentRuntime().run(request('/research-question'), (event) => { first.push(event); });
    const question = (first.find((event) => event.type === 'agent_done') as { summary: string }).summary;
    expect(question).toContain('What question should /research-question use?');
    expect(mockedTurn).not.toHaveBeenCalled();

    const second: AgentSSEEvent[] = [];
    const next = { ...request('how are sessions kept'), messages: [{ role: 'user' as const, content: '/research-question' }, { role: 'assistant' as const, content: question }, { role: 'user' as const, content: 'how are sessions kept' }] };
    await new AgentRuntime().run(next, (event) => { second.push(event); });
    const final = second.filter((event) => event.type === 'agent_done').at(-1) as { summary: string };
    expect(final.summary).toContain('Workflow /research-question: done.');
  }, 60_000);

  it('stopped in the middle, then started again from a new process state, it goes on from the first step not finished', async () => {
    const controller = new AbortController();
    const ranBefore: string[] = [];
    fakeModel((step) => {
      ranBefore.push(step);
      // Stop while write-up is running: gather has finished and its result is saved.
      if (step === 'write-up') controller.abort();
    });
    const first: AgentSSEEvent[] = [];
    await new AgentRuntime().run(request('/research-question where are tokens issued'), (event) => { first.push(event); }, controller.signal);
    const started = first.flatMap((event) => (event.type === 'structured_event' ? [(event as { event: { type: string; payload: unknown } }).event] : [])).find((event) => event.type === 'workflow.started')!;
    const runId = (started.payload as { workflowRunId: string }).workflowRunId;
    expect(first.some((event) => event.type === 'structured_event' && (event as { event: { type: string } }).event.type === 'run.cancelled')).toBe(true);
    expect(ranBefore).toEqual(['gather', 'write-up']);

    // A new run object, as after a restart: only what the disk holds is used.
    mockedTurn.mockReset();
    const stepsAgain: string[] = [];
    fakeModel((step) => stepsAgain.push(step));
    const second: AgentSSEEvent[] = [];
    await new AgentRuntime().run(request(`/research-question run=${runId}`), (event) => { second.push(event); });
    expect(stepsAgain).not.toContain('gather');
    expect(stepsAgain).toEqual(expect.arrayContaining(['write-up', 'check-claims']));
    const final = second.filter((event) => event.type === 'agent_done').at(-1) as { summary: string };
    expect(final.summary).toContain('Workflow /research-question: done.');
    // The reuse is reported as a step event, not in the summary: gather was kept from the stopped run.
    const gatherStates = second.flatMap((event) => (event.type === 'structured_event' ? [(event as { event: { type: string; payload: unknown } }).event] : []))
      .filter((event) => event.type === 'workflow.step' && (event.payload as { node: string }).node === 'gather')
      .map((event) => (event.payload as { state: string }).state);
    expect(gatherStates).toContain('reused');
  }, 60_000);
});

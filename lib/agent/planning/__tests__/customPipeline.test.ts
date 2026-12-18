import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatWithRetry, validateWithRetry, type ChatMessage, type ProviderSession } from '../../providers';
import { compile } from '@/lib/dsl/compiler';
import type { SseEvent } from '../../../util/stream';
import { runClarify, runCustomPlan } from '../customPipeline';

vi.mock('../../providers', () => ({
  chatWithRetry: vi.fn(),
  validateWithRetry: vi.fn(),
}));

const mockedChat = vi.mocked(chatWithRetry);
const mockedValidate = vi.mocked(validateWithRetry);
const session = { id: 'openai', model: 'test-model', apiKey: 'test-key' } as ProviderSession;

const clarifyPayload = {
  intent_summary: 'Onboarding flow',
  questions: [1, 2, 3].map((i) => ({
    id: `q${i}`,
    question: `Question ${i}?`,
    rationale: 'Scope',
    options: [
      { label: 'Flowchart', description: 'Ordered steps.' },
      { label: 'Org tree', description: 'Hierarchy.' },
    ],
    allow_multiple: false,
  })),
};

const smallPlan = {
  title: 'Onboarding',
  groups: [],
  nodes: [
    { name: 'Sign up', color: 'blue', icon: 'user', parent: null },
    { name: 'Verify email', color: 'blue', icon: 'mail', parent: null },
  ],
  edges: [{ source: 'Sign up', target: 'Verify email', kind: 'fwd', label: null }],
  uncertainties: [],
  omitted: [],
};

/** A plan with 12 nodes and 85 edges: above ELK_EDGE_LIMIT (80), so the pipeline must ask for a repair. */
const densePlan = {
  title: 'Dense',
  groups: [],
  nodes: Array.from({ length: 12 }, (_, i) => ({ name: `N${i}`, color: 'blue', icon: 'box', parent: null })),
  edges: Array.from({ length: 132 }, (_, k) => {
    const i = Math.floor(k / 11);
    const j = (i + 1 + (k % 11)) % 12;
    return { source: `N${i}`, target: `N${j}`, kind: 'fwd', label: null };
  })
    .filter((e, idx, all) => all.findIndex((x) => x.source === e.source && x.target === e.target) === idx)
    .slice(0, 85),
  uncertainties: [],
  omitted: [],
};

/** Routes each call by the system prompt of the stage it belongs to. */
function route(stageReply: Record<string, () => string>) {
  return async (_s: ProviderSession, messages: ChatMessage[]) => {
    const system = messages[0]!.content;
    for (const [marker, reply] of Object.entries(stageReply)) {
      if (system.includes(marker)) return reply();
    }
    throw new Error(`unexpected stage: ${system.slice(0, 60)}`);
  };
}

function collectEvents() {
  const events: SseEvent[] = [];
  return { events, send: (ev: SseEvent) => events.push(ev) };
}

beforeEach(() => {
  mockedChat.mockReset();
  mockedValidate.mockReset();
  mockedValidate.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('runClarify', () => {
  it('streams the validate, clarify and result events and returns the questions', async () => {
    mockedChat.mockResolvedValueOnce(JSON.stringify(clarifyPayload));
    const { events, send } = collectEvents();

    const result = await runClarify({ session, prompt: 'Onboarding' }, send);

    expect(result?.questions).toHaveLength(3);
    expect(events.map((e) => e.type)).toEqual(['stage', 'stage', 'stage', 'stage', 'result-clarify', 'done']);
    expect(events).toContainEqual({ type: 'result-clarify', output: result });
  });

  it('reports a validation failure as a validate error and makes no planning call', async () => {
    mockedValidate.mockResolvedValueOnce({ ok: false, error: 'bad key' });
    const { events, send } = collectEvents();

    const result = await runClarify({ session, prompt: 'x' }, send);

    expect(result).toBeNull();
    expect(events).toContainEqual({ type: 'error', stage: 'validate', message: 'bad key' });
    expect(mockedChat).not.toHaveBeenCalled();
  });

  it('turns never-valid model output into a pipeline error instead of throwing', async () => {
    vi.useFakeTimers();
    mockedChat.mockResolvedValue('');
    const { events, send } = collectEvents();

    const pending = runClarify({ session, prompt: 'x' }, send);
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result).toBeNull();
    expect(events.some((e) => e.type === 'error' && e.stage === 'pipeline')).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('forwards the abort signal to the provider validation step', async () => {
    const controller = new AbortController();
    mockedChat.mockResolvedValueOnce(JSON.stringify(clarifyPayload));

    await runClarify({ session, prompt: 'x', signal: controller.signal }, () => {});

    expect(mockedValidate).toHaveBeenCalledWith(session, expect.objectContaining({ signal: controller.signal }));
  });
});

describe('runCustomPlan', () => {
  it('compiles a valid plan into DSL and emits the result event', async () => {
    mockedChat.mockResolvedValueOnce(JSON.stringify(smallPlan));
    const { events, send } = collectEvents();

    const output = await runCustomPlan({ session, prompt: 'Onboarding', answers: [] }, send);

    expect(output.dsl).not.toBe('');
    const compiled = compile(output.dsl);
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(compiled.nodes.map((n) => n.label ?? n.name)).toEqual(expect.arrayContaining(['Sign up', 'Verify email']));
    expect(events).toContainEqual({ type: 'result', dsl: output.dsl, instructionMarkdown: undefined });
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('turns never-valid plan output into a pipeline error and an empty DSL', async () => {
    vi.useFakeTimers();
    mockedChat.mockResolvedValue('not a plan');
    const { events, send } = collectEvents();

    const pending = runCustomPlan({ session, prompt: 'x', answers: [] }, send);
    await vi.runAllTimersAsync();
    const output = await pending;

    expect(output).toEqual({ dsl: '' });
    expect(events.some((e) => e.type === 'error' && e.stage === 'pipeline')).toBe(true);
    expect(events.some((e) => e.type === 'result')).toBe(false);
  });

  it('asks the repair stage for a simpler diagram when the plan is too dense, and uses its output', async () => {
    const repairedDsl = 'Alpha [color: blue]\nBeta [color: blue]\nAlpha > Beta';
    mockedChat.mockImplementation(
      route({
        'diagram designer': () => JSON.stringify(densePlan),
        'DSL repairer': () => repairedDsl,
      }),
    );
    const { events, send } = collectEvents();

    const output = await runCustomPlan({ session, prompt: 'Dense', answers: [] }, send);

    expect(output.dsl).toBe(repairedDsl);
    expect(events).toContainEqual(expect.objectContaining({ type: 'result', dsl: repairedDsl }));
  });

  it('refuses to report success when repair returns an empty diagram', async () => {
    mockedChat.mockImplementation(
      route({
        'diagram designer': () => JSON.stringify(densePlan),
        'DSL repairer': () => '',
      }),
    );
    const { events, send } = collectEvents();

    const output = await runCustomPlan({ session, prompt: 'Dense', answers: [] }, send);

    expect(output).toEqual({ dsl: '' });
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'error', stage: 'validate-dsl', message: expect.stringMatching(/did not contain any nodes or groups/) }),
    );
    expect(events.some((e) => e.type === 'result')).toBe(false);
  });

  it('includes the Document Mode guide in the result when instruction mode is on', async () => {
    mockedChat.mockImplementation(
      route({
        'diagram designer': () => JSON.stringify(smallPlan),
        'technical mentor': () => '# Guide',
      }),
    );
    const { events, send } = collectEvents();

    await runCustomPlan({ session, prompt: 'x', answers: [], instructionMode: true }, send);

    expect(events).toContainEqual(expect.objectContaining({ type: 'result', instructionMarkdown: '# Guide' }));
  });

  // BUG (suspected): when only the optional Document Mode guide fails, runCustomPlan drops the
  // already-valid DSL and returns { dsl: '' } (customPipeline.ts:144-161). The analyze pipeline
  // keeps the diagram and records instructionFailureMarkdown (pipeline.ts:308-310).
  // Expected: the diagram DSL is still returned.
  it('keeps the DSL when only the Document Mode guide fails', async () => {
    mockedChat.mockImplementation(
      route({
        'diagram designer': () => JSON.stringify(smallPlan),
        'technical mentor': () => {
          throw new Error('guide failed');
        },
      }),
    );
    const { send } = collectEvents();

    const output = await runCustomPlan({ session, prompt: 'x', answers: [], instructionMode: true }, send);

    expect(output.dsl).not.toBe('');
  });

  it('stops cleanly when the provider call is aborted mid-plan', async () => {
    const controller = new AbortController();
    mockedChat.mockImplementation(async () => {
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    });
    const { events, send } = collectEvents();

    const output = await runCustomPlan({ session, prompt: 'x', answers: [], signal: controller.signal }, send);

    expect(output).toEqual({ dsl: '' });
    expect(events.some((e) => e.type === 'error' && e.stage === 'pipeline')).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'done' });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatWithRetry, validateWithRetry, type ProviderSession } from '../../providers';
import { compile } from '@/lib/dsl/compiler';
import type { SseEvent } from '../../../util/stream';
import { FIX_APPLY_STAGES, FIX_CLARIFY_STAGES } from '../fixStages';
import { runFix, runFixClarify } from '../fixPipeline';

vi.mock('../../providers', () => ({
  chatWithRetry: vi.fn(),
  validateWithRetry: vi.fn(),
}));

const mockedChat = vi.mocked(chatWithRetry);
const mockedValidate = vi.mocked(validateWithRetry);
const session = { id: 'openai', model: 'test-model', apiKey: 'test-key' } as ProviderSession;
const CURRENT_DSL = 'Shop [color: blue] {\n  Cart [color: blue]\n  Checkout [color: blue]\n}\nCart > Checkout';

const clarifyPayload = {
  intent_summary: 'Add payments',
  questions: [1, 2, 3].map((i) => ({
    id: `q${i}`,
    question: `Question ${i}?`,
    rationale: 'Scope',
    options: [
      { label: 'Yes', description: 'Add it.' },
      { label: 'No', description: 'Skip it.' },
    ],
    allow_multiple: false,
  })),
};

const updatedPlan = {
  title: 'Shop',
  groups: [{ name: 'Shop', color: 'blue', icon: 'store', children: ['Cart', 'Checkout', 'Payments'], parent: null }],
  nodes: [
    { name: 'Cart', color: 'blue', icon: 'cart', parent: 'Shop' },
    { name: 'Checkout', color: 'blue', icon: 'lock', parent: 'Shop' },
    { name: 'Payments', color: 'green', icon: 'card', parent: 'Shop' },
  ],
  edges: [{ source: 'Checkout', target: 'Payments', kind: 'fwd', label: null }],
  uncertainties: [],
  omitted: [],
};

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

describe('fixStages', () => {
  it('declares the clarify stages in the order the clarify pipeline emits them', () => {
    expect(FIX_CLARIFY_STAGES.map((s) => s.id)).toEqual(['validate', 'clarify']);
  });

  it('declares every stage the apply pipeline emits, with a label for each', () => {
    expect(FIX_APPLY_STAGES.map((s) => s.id)).toEqual(['validate', 'fix', 'compile', 'validate-dsl']);
    for (const stage of FIX_APPLY_STAGES) {
      expect(stage.label.length).toBeGreaterThan(0);
    }
  });
});

describe('runFixClarify', () => {
  it('streams validate and clarify events and returns the questions', async () => {
    mockedChat.mockResolvedValueOnce(JSON.stringify(clarifyPayload));
    const { events, send } = collectEvents();

    const result = await runFixClarify({ session, dsl: CURRENT_DSL, changeDescription: 'Add payments' }, send);

    expect(result?.questions).toHaveLength(3);
    expect(events.filter((e) => e.type === 'stage').map((e) => (e as { stage: string }).stage)).toEqual([
      'validate',
      'validate',
      'clarify',
      'clarify',
    ]);
    expect(events).toContainEqual({ type: 'result-clarify', output: result });
  });

  it('returns null and reports a validation error when the provider is not usable', async () => {
    mockedValidate.mockResolvedValueOnce({ ok: false, error: 'quota gone' });
    const { events, send } = collectEvents();

    const result = await runFixClarify({ session, dsl: CURRENT_DSL, changeDescription: 'x' }, send);

    expect(result).toBeNull();
    expect(events).toContainEqual({ type: 'error', stage: 'validate', message: 'quota gone' });
    expect(mockedChat).not.toHaveBeenCalled();
  });

  it('reports a non-retryable provider failure as a pipeline error without throwing', async () => {
    mockedChat.mockRejectedValueOnce(new Error('invalid request shape'));
    const { events, send } = collectEvents();

    const result = await runFixClarify({ session, dsl: CURRENT_DSL, changeDescription: 'x' }, send);

    expect(result).toBeNull();
    expect(events).toContainEqual({ type: 'error', stage: 'pipeline', message: 'invalid request shape' });
    expect(events.at(-1)).toEqual({ type: 'done' });
  });
});

describe('runFix', () => {
  it('applies the change, compiles the DSL and returns it with a result event', async () => {
    mockedChat.mockResolvedValueOnce(JSON.stringify(updatedPlan));
    const { events, send } = collectEvents();

    const output = await runFix(
      { session, dsl: CURRENT_DSL, changeDescription: 'Add a payments node', answers: [] },
      send,
    );

    const compiled = compile(output.dsl);
    expect(compiled.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    expect(compiled.nodes.map((n) => n.label ?? n.name)).toContain('Payments');
    expect(events).toContainEqual({ type: 'result', dsl: output.dsl });
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('emits only stage ids that the apply stage list declares', async () => {
    mockedChat.mockResolvedValueOnce(JSON.stringify(updatedPlan));
    const { events, send } = collectEvents();

    await runFix({ session, dsl: CURRENT_DSL, changeDescription: 'x', answers: [] }, send);

    const declared = new Set(FIX_APPLY_STAGES.map((s) => s.id));
    const emitted = events
      .filter((e): e is Extract<SseEvent, { type: 'stage' }> => e.type === 'stage')
      .map((e) => e.stage);
    expect(emitted.length).toBeGreaterThan(0);
    for (const id of emitted) {
      expect(declared.has(id)).toBe(true);
    }
  });

  it('returns an empty DSL and a pipeline error when the model never produces a valid plan', async () => {
    vi.useFakeTimers();
    mockedChat.mockResolvedValue('');
    const { events, send } = collectEvents();

    const pending = runFix({ session, dsl: CURRENT_DSL, changeDescription: 'x', answers: [] }, send);
    await vi.runAllTimersAsync();
    const output = await pending;

    expect(output).toEqual({ dsl: '' });
    expect(events.some((e) => e.type === 'error' && e.stage === 'pipeline')).toBe(true);
    expect(events.some((e) => e.type === 'result')).toBe(false);
  });

  it('returns an empty DSL when provider validation fails, without calling the model', async () => {
    mockedValidate.mockResolvedValueOnce({ ok: false, error: 'bad key' });
    const { events, send } = collectEvents();

    const output = await runFix({ session, dsl: CURRENT_DSL, changeDescription: 'x', answers: [] }, send);

    expect(output).toEqual({ dsl: '' });
    expect(events).toContainEqual({ type: 'error', stage: 'validate', message: 'bad key' });
    expect(mockedChat).not.toHaveBeenCalled();
  });

  it('stops with an empty DSL when the caller aborts during the fix call', async () => {
    const controller = new AbortController();
    mockedChat.mockImplementation(async () => {
      controller.abort();
      throw new DOMException('Aborted', 'AbortError');
    });
    const { events, send } = collectEvents();

    const output = await runFix(
      { session, dsl: CURRENT_DSL, changeDescription: 'x', answers: [], signal: controller.signal },
      send,
    );

    expect(output).toEqual({ dsl: '' });
    expect(events.some((e) => e.type === 'error' && e.stage === 'pipeline')).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'done' });
  });
});

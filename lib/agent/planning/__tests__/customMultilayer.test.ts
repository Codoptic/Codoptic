import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chatWithRetry, validateWithRetry, type ChatMessage, type ProviderSession } from '../../providers';
import { compile } from '@/lib/dsl/compiler';
import type { SseEvent } from '../../../util/stream';
import { promptOverviewDslFromCatalog, runCustomMultiLayerPlan, type CustomLayerCatalog } from '../customMultilayer';

vi.mock('../../providers', () => ({
  chatWithRetry: vi.fn(),
  validateWithRetry: vi.fn(),
}));

const mockedChat = vi.mocked(chatWithRetry);
const mockedValidate = vi.mocked(validateWithRetry);
const session = { id: 'openai', model: 'test-model', apiKey: 'test-key' } as ProviderSession;

const catalogPayload = {
  layers: [
    { name: 'Frontend', description: 'UI', color: 'blue', icon: 'monitor', key_elements: ['Login page', 'Cart view'], boundary_deps: ['API'] },
    { name: 'API', description: 'Services', color: 'green', icon: 'server', key_elements: ['Auth service', 'Order service'], boundary_deps: ['Frontend', 'Data'] },
    { name: 'Data', description: 'Storage', color: 'amber', icon: 'database', key_elements: ['Orders table', 'Users table'], boundary_deps: ['API'] },
  ],
  cross_layer_edges: [
    { source: 'Frontend', target: 'API', kind: 'fwd', label: 'HTTP' },
    { source: 'API', target: 'Data', kind: 'bi', label: null },
  ],
};

function planFor(layerName: string) {
  return {
    title: layerName,
    groups: [],
    nodes: [
      { name: `${layerName} core`, color: 'blue', icon: 'box', parent: null },
      { name: `${layerName} store`, color: 'blue', icon: 'box', parent: null },
    ],
    edges: [{ source: `${layerName} core`, target: `${layerName} store`, kind: 'fwd', label: null }],
    uncertainties: [],
    omitted: [],
  };
}

/** Answers each pipeline stage by inspecting its system prompt, so calls can run in any order. */
function respond(messages: ChatMessage[]): string {
  const system = messages[0]!.content;
  const user = messages.at(-1)!.content;
  if (system.includes('decomposing')) return JSON.stringify(catalogPayload);
  if (system.includes('technical mentor')) return '# Build guide';
  if (system.includes('DSL repairer')) return '';
  const layer = user.match(/Sub-diagram for the "([^"]+)" layer/);
  return JSON.stringify(planFor(layer ? layer[1]! : 'Overview'));
}

function collectEvents() {
  const events: SseEvent[] = [];
  return { events, send: (ev: SseEvent) => events.push(ev) };
}

function groupNames(dsl: string): string[] {
  return compile(dsl).groups.map((g) => g.label ?? g.name);
}

beforeEach(() => {
  mockedChat.mockReset();
  mockedValidate.mockReset();
  mockedValidate.mockResolvedValue({ ok: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('promptOverviewDslFromCatalog', () => {
  const catalog = catalogPayload as CustomLayerCatalog;

  it('emits one group per layer holding its key elements, which compiles cleanly', () => {
    const dsl = promptOverviewDslFromCatalog(catalog);

    expect(groupNames(dsl)).toEqual(['Frontend', 'API', 'Data']);
    const diagram = compile(dsl);
    expect(diagram.nodes.map((n) => n.label ?? n.name)).toEqual(
      expect.arrayContaining(['Login page', 'Cart view', 'Auth service', 'Orders table']),
    );
    expect(diagram.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  });

  it('shows at most six elements per layer in the overview', () => {
    const wide: CustomLayerCatalog = {
      ...catalog,
      layers: [
        { ...catalog.layers[0]!, key_elements: Array.from({ length: 8 }, (_, i) => `Element ${i + 1}`) },
        catalog.layers[1]!,
        catalog.layers[2]!,
      ],
    };

    const diagram = compile(promptOverviewDslFromCatalog(wide));

    const frontendChildren = diagram.nodes.filter((n) => (n.label ?? n.name).startsWith('Element'));
    expect(frontendChildren).toHaveLength(6);
  });

  it('maps every edge kind to its DSL operator', () => {
    const kinds = ['fwd', 'bwd', 'bi', 'dashed', 'thick'] as const;
    const ops = ['>', '<', '<>', '--', '=>'];
    const wired: CustomLayerCatalog = {
      ...catalog,
      cross_layer_edges: kinds.map((kind) => ({ source: 'Frontend', target: 'API', kind, label: null })),
    };

    const dsl = promptOverviewDslFromCatalog(wired);

    for (const op of ops) {
      expect(dsl).toContain(`Frontend ${op} API`);
    }
  });

  it('matches edge endpoints case-insensitively and drops edges to unknown layers', () => {
    const edges: CustomLayerCatalog = {
      ...catalog,
      cross_layer_edges: [
        { source: 'frontend', target: 'API', kind: 'fwd', label: null },
        { source: 'Frontend', target: 'Ghost layer', kind: 'fwd', label: null },
      ],
    };

    const dsl = promptOverviewDslFromCatalog(edges);

    expect(dsl).toContain('Frontend > API');
    expect(dsl).not.toContain('Ghost');
  });

  it('makes duplicate element names unique within a layer', () => {
    const dup: CustomLayerCatalog = {
      ...catalog,
      layers: [
        { ...catalog.layers[0]!, key_elements: ['Cache', 'Cache'] },
        catalog.layers[1]!,
        catalog.layers[2]!,
      ],
    };

    const diagram = compile(promptOverviewDslFromCatalog(dup));

    const labels = diagram.nodes.map((n) => n.label ?? n.name);
    expect(labels).toEqual(expect.arrayContaining(['Cache', 'Cache 2']));
  });

  // BUG (suspected): two layers with the same name share one DSL name. layerDslNames is keyed by the
  // raw layer name (customMultilayer.ts:190), so the second layer overwrites the first and both
  // overview groups are emitted under the same name (customMultilayer.ts:194). Expected: two
  // distinct overview groups.
  it('gives two layers with the same name two distinct overview groups', () => {
    const twins: CustomLayerCatalog = {
      ...catalog,
      layers: [
        { ...catalog.layers[0]!, name: 'Core' },
        { ...catalog.layers[1]!, name: 'Core' },
        catalog.layers[2]!,
      ],
      cross_layer_edges: [],
    };

    // Actual output: "Core 2" [X], "Core 2" [Y], "Data" [Z]. Three groups, two of them sharing a name.
    const names = groupNames(promptOverviewDslFromCatalog(twins));

    expect(names).toHaveLength(3);
    expect(new Set(names).size).toBe(3);
  });
});

describe('runCustomMultiLayerPlan', () => {
  it('emits one overview and one sub-diagram per layer, in catalog order', async () => {
    mockedChat.mockImplementation(async (_s, messages) => respond(messages as ChatMessage[]));
    const { events, send } = collectEvents();

    const result = await runCustomMultiLayerPlan(
      { session, prompt: 'Shop platform', answers: [] },
      send,
    );

    expect(result).not.toBeNull();
    expect(result!.overview.name).toBe('Overview');
    expect(result!.layers.map((l) => l.name)).toEqual(['Frontend', 'API', 'Data']);
    for (const layer of result!.layers) {
      expect(compile(layer.dsl).diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
    }
    const resultEvent = events.find((e) => e.type === 'result-multilayer');
    expect(resultEvent).toBeDefined();
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('falls back to a single group of key elements when one layer plan fails', async () => {
    mockedChat.mockImplementation(async (_s, messages) => {
      const msgs = messages as ChatMessage[];
      if (msgs.at(-1)!.content.includes('Sub-diagram for the "API" layer')) {
        throw new Error('plan blew up');
      }
      return respond(msgs);
    });
    const { events, send } = collectEvents();

    const result = await runCustomMultiLayerPlan({ session, prompt: 'Shop', answers: [] }, send);

    expect(result).not.toBeNull();
    expect(result!.layers).toHaveLength(3);
    const api = result!.layers.find((l) => l.name === 'API')!;
    expect(api.dsl).toContain('// API (fallback)');
    expect(api.dsl).toContain('API [color: green, icon: server] {');
    expect(api.dsl).toContain('Auth service');
    expect(events.some((e) => e.type === 'log' && e.level === 'error' && /API failed; using fallback/.test(e.message))).toBe(true);
  });

  it('reports a pipeline error and returns null when the layer catalog never validates', async () => {
    vi.useFakeTimers();
    mockedChat.mockResolvedValue(JSON.stringify({ layers: [catalogPayload.layers[0]], cross_layer_edges: [] }));
    const { events, send } = collectEvents();

    const pending = runCustomMultiLayerPlan({ session, prompt: 'Shop', answers: [] }, send);
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result).toBeNull();
    expect(events.some((e) => e.type === 'error' && e.stage === 'pipeline')).toBe(true);
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('stops with a null result when the caller aborts during the catalog call', async () => {
    mockedChat.mockRejectedValue(new DOMException('Aborted', 'AbortError'));
    const { events, send } = collectEvents();

    const result = await runCustomMultiLayerPlan(
      { session, prompt: 'Shop', answers: [], signal: AbortSignal.abort() },
      send,
    );

    expect(result).toBeNull();
    expect(events.some((e) => e.type === 'error' && e.stage === 'pipeline')).toBe(true);
  });

  it('returns null without planning when provider validation fails', async () => {
    mockedValidate.mockResolvedValueOnce({ ok: false, error: 'missing key' });
    const { events, send } = collectEvents();

    const result = await runCustomMultiLayerPlan({ session, prompt: 'Shop', answers: [] }, send);

    expect(result).toBeNull();
    expect(mockedChat).not.toHaveBeenCalled();
    expect(events).toContainEqual({ type: 'error', stage: 'validate', message: 'missing key' });
  });

  it('includes the Document Mode guide when instruction mode is on', async () => {
    mockedChat.mockImplementation(async (_s, messages) => respond(messages as ChatMessage[]));
    const { events, send } = collectEvents();

    await runCustomMultiLayerPlan({ session, prompt: 'Shop', answers: [], instructionMode: true }, send);

    const resultEvent = events.find((e) => e.type === 'result-multilayer') as { instructionMarkdown?: string };
    expect(resultEvent.instructionMarkdown).toBe('# Build guide');
  });

  // BUG (suspected): when the guide call fails, the whole multi-layer result is discarded and
  // null is returned (customMultilayer.ts:389-402 has no fallback). The single-diagram analyze
  // pipeline keeps the saved diagram and writes instructionFailureMarkdown (pipeline.ts:308-310).
  // Expected: the diagram is still returned with a failure note.
  it('keeps the diagram when only the Document Mode guide fails', async () => {
    mockedChat.mockImplementation(async (_s, messages) => {
      const msgs = messages as ChatMessage[];
      if (msgs[0]!.content.includes('technical mentor')) throw new Error('guide failed');
      return respond(msgs);
    });
    const { send } = collectEvents();

    const result = await runCustomMultiLayerPlan(
      { session, prompt: 'Shop', answers: [], instructionMode: true },
      send,
    );

    expect(result).not.toBeNull();
    expect(result!.layers).toHaveLength(3);
    expect(result!.overview.dsl).toContain('Frontend');
  });
});

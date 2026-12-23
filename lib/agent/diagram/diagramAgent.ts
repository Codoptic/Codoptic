/**
 * Agentic diagram generation. The diagram is drawn by the same agent loop and read-only tools Code Space uses
 * (repo_map, list_files, glob, search_text, semantic_search, read_file, dependency_trace), plus compile_diagram, which
 * reports every problem that would change what is drawn. The model explores the real code, writes the DSL, and keeps
 * fixing it until the check passes; the run returns the last source that passed. Nothing is guessed from file names
 * alone and nothing is dropped silently, which is what the fixed scan-summarise-plan pipeline did.
 *
 * Events follow the analyze route's stream contract (stage, log, result, error, done), so the explorer UI needs no change.
 */
import type { ProviderSession, ToolSpec } from '@/lib/agent/providers';
import { gitContext } from '@/lib/diagram-drift/git';
import { checkDiagramDsl, formatDiagramCheck } from '@/lib/dsl/check';
import { knownIconNames } from '@/lib/icons/registry';
import { CodeAgentLoop, buildCodeSystemPrompt, buildCodeSeedMessage } from '@/lib/code-space/runtime/codeAgentLoop';
import type { ContextGraphResult } from '@/lib/code-space/runtime/contextGraphEngine';
import { PermissionManager } from '@/lib/code-space/runtime/permissionManager';
import { createRunSpendMeter } from '@/lib/code-space/runtime/spendMeter';
import { TerminalRunner } from '@/lib/code-space/runtime/terminalRunner';
import { TodoBoard } from '@/lib/code-space/runtime/todoBoard';
import { ToolBudget } from '@/lib/code-space/runtime/toolBudget';
import { ToolExecutor, ASK_MODE_TOOL_SPECS, type CodeAgentContext, type LedgerEntry } from '@/lib/code-space/runtime/toolExecutor';
import { createDefaultToolRegistry } from '@/lib/code-space/runtime/toolRegistry';

export type DiagramKind = 'architecture' | 'sequence' | 'class' | 'data-flow' | 'deployment';

export type DiagramEvent =
  | { type: 'stage'; stage: string; status: 'start' | 'progress' | 'done'; message: string }
  | { type: 'log'; stage: string; level: 'info' | 'warn'; message: string }
  | { type: 'result'; dsl: string; instructionMarkdown?: string; sourceRoot?: string; sourceCommit?: string | null }
  | { type: 'error'; stage: string; message: string }
  | { type: 'done' };

export interface DiagramAgentInput {
  root: string;
  projectName: string;
  session: ProviderSession;
  kind: DiagramKind;
  focus?: string;
  /** Wall-clock limit for the whole run. Default 10 minutes. */
  deadlineMs?: number;
  signal?: AbortSignal;
}

/** Read-only exploration tools plus the diagram check. No edits, no shell. */
const DIAGRAM_TOOLS: ToolSpec[] = ASK_MODE_TOOL_SPECS.filter((spec) =>
  ['read_file', 'list_files', 'glob', 'search_text', 'semantic_search', 'repo_map', 'dependency_trace', 'lsp', 'git_status', 'todo_write', 'attempt_completion', 'compile_diagram'].includes(spec.name),
);

const KIND_GUIDE: Record<DiagramKind, string> = {
  architecture: 'the main components (apps, services, modules, stores, external services) grouped by subsystem, and how requests and data move between them',
  'data-flow': 'where data enters, every place it is transformed or stored, and where it leaves, with each edge labelled by the data it carries',
  deployment: 'what runs where (processes, containers, hosted services, databases, queues) and how they connect at runtime',
  class: 'the main types and classes grouped by module, each as a class box (shape: class) listing its key fields and methods, with UML relation edges for inheritance, implementation, composition, aggregation and use',
  sequence: 'one representative request end to end, starting with diagram: sequence, participants declared once, then the messages in call order with labels that say what is sent (for example "POST /login"), and a note or alt frame where the flow branches',
};

export function diagramSystemAddendum(): string {
  return [
    'You are drawing a diagram of this repository in the Codoptic diagram DSL. Work only from code you have read.',
    '',
    'DSL:',
    '- A node is one line: `Name [icon: server, color: blue, note: "short note"]`. Properties are optional.',
    '- A group: `Name [color: indigo, icon: layers] {` then nodes and groups inside, then `}`.',
    '- An edge: `Source > Target: label`, with spaces around the operator. Operators: `>` forward, `<` backward, `<>` both, `--` loose or optional, `=>` main path.',
    '- A node that stands for one file, or for one declaration in a file, carries its source: `Auth Service [source: "lib/auth/session.ts:42"]`. The path is relative to the repository root and the line is the line of its main declaration. Only write a path you have read, and check it with compile_diagram: a path that is not in the repository is reported as an error.',
    '- Names are unique across the whole diagram and are what edges refer to. Put a name or value that holds `[ ] { } : ,` in double quotes: `[note: "reads orders, writes totals"]`.',
    `- Colours: orange, green, yellow, amber, coral, teal, slate, indigo, blue, purple, lime, sky, red, pink, gray.`,
    '- Shapes: Name [shape: cylinder] for a database, actor for a person, queue, document, cloud, diamond for a decision, hexagon, circle, rounded; the default rect needs no shape. An unknown shape is an error.',
    '- Class box: Name [shape: class, field: "- id: int", method: "+ save(): void"], one field: or method: per member, in order. Relation edges: Dog > Animal [relation: inheritance], also implementation, composition, aggregation, dependency.',
    '- Sequence diagram: the first line is diagram: sequence. Messages are edges in the order written: A > B: call, A => B: async, A -- B: result (B replies to A), A > A: self step. Notes: note over A, B: text. Frames: alt [condition], else, loop [every 5s], opt, each closed by end.',
    `- Icons: ${knownIconNames().join(', ')}.`,
    '',
    'Rules for a useful diagram:',
    '- Name components by what they do ("Auth Service", "Job Queue"), not by file path; put the path in note when it helps.',
    '- 8 to 40 nodes, at most 60 edges, at most two levels of groups. Merge trivial helpers into the component that owns them.',
    '- Every edge connects declared names and carries a short verb label ("calls", "reads", "publishes").',
    '- Check the source with compile_diagram and fix every error it reports until it says OK. Treat its warnings as things to fix when they make the diagram less clear.',
    '- When it reports OK, finish with one sentence saying what the diagram shows. Do not paste the diagram in the answer: the last source that passed is the result.',
  ].join('\n');
}

export function diagramTask(kind: DiagramKind, focus?: string): string {
  return [
    `Draw a ${kind} diagram of this repository showing ${KIND_GUIDE[kind]}.`,
    focus?.trim() ? `Focus on: ${focus.trim()}.` : '',
    'Explore first (repo_map, then list_files, glob, search_text and read_file on entry points, routes, services and configuration) so every component and edge comes from the code. Then write the diagram and check it with compile_diagram until it reports OK.',
  ]
    .filter(Boolean)
    .join('\n');
}

const EMPTY_CONTEXT: ContextGraphResult = {
  filesConsidered: 0,
  files: [],
  selectedFiles: [],
  omittedRelevantCandidates: [],
  terms: [],
  dependencyEdges: [],
  testCandidates: [],
  validationCandidates: [],
  missingContextWarnings: [],
  confidence: 'low',
};

/** Pull the last fenced block out of a reply, for a model that pasted its diagram instead of checking it. */
function lastFencedBlock(text: string): string | null {
  const blocks = Array.from(text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)).map((m) => m[1]!);
  return blocks.at(-1)?.trim() || null;
}

export async function runDiagramAgent(input: DiagramAgentInput, send: (event: DiagramEvent) => void): Promise<{ dsl: string | null }> {
  const deadline = AbortSignal.timeout(input.deadlineMs ?? 10 * 60_000);
  const signal = input.signal ? AbortSignal.any([input.signal, deadline]) : deadline;
  const runId = `diagram-${Date.now().toString(36)}`;
  send({ type: 'stage', stage: 'context', status: 'start', message: 'Exploring the repository…' });
  const ctx: CodeAgentContext = {
    root: input.root,
    runId,
    projectId: input.projectName,
    sessionId: runId,
    autonomy: 'suggest_only',
    emit: (event) => {
      const e = event as { type: string; tool?: string; input?: Record<string, unknown>; isError?: boolean; output?: unknown };
      if (e.type === 'tool_start' && e.tool) {
        const arg = e.input?.path ?? e.input?.pattern ?? e.input?.query ?? e.input?.focus ?? '';
        send({ type: 'log', stage: e.tool === 'compile_diagram' ? 'compile' : 'context', level: 'info', message: `${e.tool}${arg ? ` ${String(arg).slice(0, 80)}` : ''}` });
        // The panel animates by stage: move it to compile on the first check.
        if (e.tool === 'compile_diagram') send({ type: 'stage', stage: 'compile', status: 'start', message: 'Checking the diagram…' });
      } else if (e.type === 'tool_result' && e.tool === 'compile_diagram') {
        send({ type: 'stage', stage: 'compile', status: 'progress', message: String(e.output ?? '').split('\n')[0]!.slice(0, 160) });
      }
    },
    emitRuntime: async () => {},
    ledger: new Map<string, LedgerEntry>(),
    proposedFiles: new Set(),
    proposedLedger: new Map(),
    editFailures: new Map(),
    readFiles: new Set(),
    artifacts: new Map(),
    checkpoints: [],
    registry: createDefaultToolRegistry(),
    permission: new PermissionManager(),
    terminal: new TerminalRunner(),
    signal,
    todoBoard: new TodoBoard(runId),
    permissionMode: 'ask',
    spendMeter: createRunSpendMeter(input.session.id),
  };
  const loop = new CodeAgentLoop(new ToolExecutor(ctx.registry, ctx.permission));
  const task = diagramTask(input.kind, input.focus);
  loop.seed(
    `${buildCodeSystemPrompt(input.projectName, [], 'suggest_only', 'ask')}\n\n${diagramSystemAddendum()}`,
    await buildCodeSeedMessage(input.root, task, EMPTY_CONTEXT, [], undefined, input.session.model, undefined, undefined, undefined, 'suggest_only'),
  );
  let summary = '';
  try {
    const result = await loop.run(ctx, { session: input.session, budget: new ToolBudget(80, 80), signal, spend: ctx.spendMeter, tools: DIAGRAM_TOOLS, task, evidenceGate: false, requireCompletionCall: true });
    summary = result.summary;
  } catch (error) {
    if (input.signal?.aborted) throw error;
    if (!deadline.aborted) throw error;
    send({ type: 'log', stage: 'context', level: 'warn', message: 'The time limit was reached; using the last diagram that passed its check.' });
  }
  send({ type: 'stage', stage: 'compile', status: 'done', message: 'Exploration finished' });
  let dsl = ctx.lastDiagram?.dsl ?? null;
  if (!dsl) {
    // A model that pasted its diagram instead of checking it: check it here, and use it only if it passes.
    const pasted = lastFencedBlock(summary);
    if (pasted) {
      const check = checkDiagramDsl(pasted);
      if (check.ok) dsl = pasted;
      else send({ type: 'log', stage: 'compile', level: 'warn', message: `The diagram in the answer failed its check: ${formatDiagramCheck(check).split('\n').slice(1, 3).join(' ')}` });
    }
  }
  if (!dsl) {
    send({ type: 'error', stage: 'compile', message: 'The agent did not produce a diagram that passes its check. Try again, or narrow the focus.' });
    send({ type: 'done' });
    return { dsl: null };
  }
  const stats = checkDiagramDsl(dsl).stats;
  send({ type: 'stage', stage: 'validate-dsl', status: 'done', message: `Diagram checked: ${stats.groups} groups, ${stats.nodes} nodes, ${stats.edges} edges` });
  // The repository root and commit travel with the result, so `source` attributes can be checked for drift later.
  const sourceCommit = (await gitContext(input.root).catch(() => null))?.head ?? null;
  send({ type: 'result', dsl, sourceRoot: input.root, sourceCommit });
  send({ type: 'done' });
  return { dsl };
}

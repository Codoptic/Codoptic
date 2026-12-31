import { createHash } from 'node:crypto';
import type { SubagentResult, SubagentSpawnRequest } from '../subagentRunner';
import type { Workflow, WorkflowStep } from './workflowFormat';
import { classifyVerdict, isLimit, isRetryable, parseList, renderPrompt, reviewPrompt, verdictOf } from './workflowPrompt';
import { commitOf as projectCommitOf, envChangeReason, type RunEnvironment } from './workflowReuse';
import { limitFromError, MODEL_MISSING_WAIT_MS, modelMissingWait, type LimitSignal } from './workflowLimits';
import { withKeptWork } from '../helperOutcome';
import { providerFailureKind } from '@/lib/agent/providers/retry';
import { mergeWorkBranches, type MergeDeps, type MergeEnd } from './workflowMerge';
import { combineBranches, type BaseSource, type BaseStart } from './workflowBase';
import { defaultWorkflowCheckDeps, type WorkflowCheckDeps } from './workflowChecks';
import type { CommandCheckOutcome } from './workflowCommandCheck';
import { loadRun, newRunId, saveNode, saveRun, type NodeRecord, type RunRecord, type RunStatus, type StepMeta } from './workflowStore';

/**
 * Runs a saved workflow through the helpers Codoptic already has: every step is one call to `runner.spawn`, the same
 * call a helper started by the model makes. Steps that do not depend on each other run at once, up to a limit. Steps that
 * may change the same file never run at once. Each finished step is saved, keyed by a hash of its definition, its inputs
 * and the keys of the steps it used, so a resume reuses exactly the results that are still valid.
 */

/** The one thing the engine needs from the helper system. `SubagentRunner` satisfies it. */
export interface WorkflowHelperRunner {
  /** A typed `limit` says the provider limited the call and when it resets. A plain failure carries none. */
  spawn(request: SubagentSpawnRequest): Promise<HelperReply>;
}

export type NodeEventState = 'running' | 'retrying' | 'done' | 'reused' | 'failed' | 'skipped' | 'stopped';

export interface WorkflowEvent {
  runId: string;
  node: string;
  state: NodeEventState;
  detail?: string;
  /** A command check: the command, and the last lines of its output when it failed. */
  command?: string;
  lines?: string[];
  /** A command that needs the person's OK before it runs: send it back as `approved` to go on. */
  approve?: string;
  /** The model that answered the step, when it differs from the one before it in this run: said once per change. */
  model?: string;
}

export interface WorkflowOptions {
  workflow: Workflow;
  /** Values for the workflow's inputs, by name. Undeclared names are ignored. */
  inputs: Record<string, string>;
  runner: WorkflowHelperRunner;
  /** The folder of this project's runs. */
  runsDir: string;
  /** A new run's id. Ignored when resuming. */
  runId?: string;
  /** Continue this earlier run from the first step that is not finished. */
  resume?: string;
  /** With resume: this step and every step that waits on it run again, even where their results were saved. */
  rerunFrom?: string;
  /** Stops the run: helpers already running are cancelled, and nothing new starts. */
  signal?: AbortSignal;
  /** The project folder. When set, the branches of a run's finished write steps are merged into it at the end. */
  projectRoot?: string;
  /** Replaces the merge's git and check steps. For tests. */
  mergeDeps?: Partial<MergeDeps>;
  /** Steps running at once, from 1 to 8. Default 4. */
  maxParallel?: number;
  /** Command checks the person has approved, by the text shown for them. */
  approved?: string[];
  /** Replaces the copies and the command runs of a command check. For tests. */
  checks?: Partial<WorkflowCheckDeps>;
  /** The model the person asked for this run. A finished step saved on another model runs again on resume. */
  model?: string;
  /** Reads the project's commit. For tests; the default reads the project folder's HEAD. */
  commitOf?: (root: string) => string;
  onEvent?: (event: WorkflowEvent) => void;
}

export interface NodeOutcome {
  node: string;
  state: 'done' | 'failed' | 'skipped' | 'stopped' | 'pending';
  detail?: string;
}

export interface WorkflowOutcome {
  runId: string;
  status: RunStatus | 'refused';
  reason?: string;
  nodes: NodeOutcome[];
  /** Commands that wait for the person's OK. Resume with them in `approved`. */
  approvals?: Array<{ node: string; command: string; key: string }>;
  /** The end-of-run merge of write steps' branches. Undefined when no write step produced one. */
  merge?: MergeEnd;
  /** When paused by a limit that stated its reset: milliseconds until it. Undefined when it did not say. */
  resumeInMs?: number;
  /** Set when the pause is a model no key can call just now: the model's name, when the error named it. */
  resumeModel?: { model?: string };
  /** Steps a helper ran in this call. */
  ran: number;
  /** Steps whose saved result was reused. */
  reused: number;
}

type NodeState = 'waiting' | 'running' | 'done' | 'failed' | 'skipped' | 'stopped';

interface Node {
  name: string;
  step: WorkflowStep;
  /** Set for an item of a per-item step. */
  index?: number;
  item?: unknown;
  /** The per-item step this item belongs to. */
  group?: string;
  /** For a per-item step: its items, once the list it repeats over is known. */
  children: string[];
  expanded: boolean;
  state: NodeState;
  key?: string;
  result?: string;
  list?: unknown[];
  branch?: string;
  changedFiles?: string[];
  detail?: string;
  /** A failed or stopped step's own branch from an earlier run: a run again starts from it. */
  resumeFrom?: string;
  /** The files that branch already changed. */
  resumeFiles?: string[];
}

/** Work this step has already saved: the branch a try starts from, and the files it changed. */
interface OwnWork { branch: string; files: string[] }

/** A helper's reply. `failure` (on SubagentResult) is the helper's typed failure: its provider kind and any stated wait. */
export type HelperReply = SubagentResult & { limit?: LimitSignal };

/**
 * What a failed helper says about itself, from its typed failure or a thrown error's fields. `typed` is true when a provider kind
 * was read: then the reason's words are not matched. A limit carries its stated reset; an outage is retried once.
 */
interface TypedFailure { typed: boolean; limit?: LimitSignal; retryable: boolean }
/** What the card says for a model no key can call just now: which model, and when it tries again. */
export function missingModelSentence(model?: string): string {
  return `The model ${model ?? 'it chose'} is not available just now. The run tries again in 5 minutes.`;
}

function typedFailure(reply: HelperReply | undefined, error?: unknown): TypedFailure {
  if (reply?.limit) return { typed: true, limit: reply.limit, retryable: false };
  const failure = reply?.failure;
  const kind = failure && failure.kind !== 'error' ? failure.kind : error !== undefined ? providerFailureKind(error) : undefined;
  if (kind === undefined) return { typed: false, retryable: false };
  const retryAfterMs = failure?.retryAfterMs ?? (error as { retryAfterMs?: unknown } | undefined)?.retryAfterMs;
  const limit = error !== undefined ? limitFromError(error) : undefined;
  const isLimit = kind === 'rate_limit' || kind === 'gateway_limit' || kind === 'model_missing';
  // A model no key can call is a pause that resumes by itself, not a failure: the step waits, and the run says which model.
  const fallbackWait = kind === 'model_missing' ? MODEL_MISSING_WAIT_MS : typeof retryAfterMs === 'number' && retryAfterMs >= 0 ? retryAfterMs : undefined;
  const named = kind === 'model_missing' && failure?.model ? { model: failure.model } : {};
  const signal: LimitSignal | undefined = limit ?? (isLimit ? { kind: kind as LimitSignal['kind'], ...(fallbackWait !== undefined ? { waitMs: fallbackWait } : {}), ...named } : undefined);
  return { typed: true, ...(signal ? { limit: signal } : {}), retryable: kind === 'upstream' || kind === 'no_first_token' };
}

type Attempt = { ok: true; result: string; list?: unknown[]; branch?: string; changedFiles?: string[]; endedEarly?: boolean; models?: string[] } | ({ ok: false; reason: string; stalled?: boolean; branch?: string; models?: string[]; approval?: { command: string; key: string }; lines?: string[]; command?: string } & Partial<TypedFailure>);

/** The outcome of a step's command check, as the engine reads it. */
type CheckVerdict = { ok: true } | { ok: false; reason: string; lines?: string[]; command?: string; approval?: { command: string; key: string } };

const hashOf = (value: unknown): string => createHash('sha256').update(stable(value)).digest('hex');

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort().map((key) => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Two writers clash when either has no file list (it may change anything) or their lists share a file or a folder. */
export function filesOverlap(a: string[] | undefined, b: string[] | undefined): boolean {
  if (!a || !b) return true;
  return a.some((file) => b.some((other) => file === other || file.startsWith(`${other}/`) || other.startsWith(`${file}/`)));
}

function stepsMeta(workflow: Workflow): StepMeta[] {
  return workflow.steps.map((step) => ({
    id: step.id,
    needs: step.needs,
    ...(step.each ? { each: step.each } : {}),
    mode: step.mode,
    ...(step.files ? { files: step.files } : {}),
    check: step.check,
    does: step.does,
    inputs: step.inputs,
  }));
}

function refused(runId: string, reason: string): WorkflowOutcome {
  return { runId, status: 'refused', reason, nodes: [], ran: 0, reused: 0 };
}

const clampParallel = (value: number | undefined): number => Math.max(1, Math.min(8, Math.floor(value ?? 4)));

export async function runWorkflow(options: WorkflowOptions): Promise<WorkflowOutcome> {
  const { workflow, runner, runsDir, signal, onEvent } = options;
  const maxParallel = clampParallel(options.maxParallel);
  const checks: WorkflowCheckDeps = { ...defaultWorkflowCheckDeps, ...options.checks };
  let runId: string;
  let run: RunRecord;
  let prior = new Map<string, NodeRecord>();

  if (options.resume !== undefined) {
    const loaded = loadRun(runsDir, options.resume);
    if (!loaded) return refused(options.resume, `there is no run ${options.resume} to resume`);
    if (loaded.run.workflow !== workflow.name) return refused(options.resume, `run ${options.resume} belongs to the workflow "${loaded.run.workflow}", not "${workflow.name}"`);
    runId = loaded.run.runId;
    prior = loaded.nodes;
    if (options.rerunFrom !== undefined) {
      const again = new Set<string>([options.rerunFrom]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const step of workflow.steps) {
          if (!again.has(step.id) && step.needs.some((id) => again.has(id))) {
            again.add(step.id);
            grew = true;
          }
        }
      }
      for (const [name, record] of prior) if (again.has(record.step)) prior.delete(name);
    }
    run = { ...loaded.run, status: 'running', steps: stepsMeta(workflow) };
  } else {
    runId = options.runId ?? newRunId();
    const missing = workflow.inputs.find((input) => input.required && !(options.inputs[input.name] ?? '').trim());
    if (missing) return refused(runId, `input "${missing.name}" is required`);
    const inputs: Record<string, string> = {};
    for (const input of workflow.inputs) if (options.inputs[input.name] !== undefined) inputs[input.name] = options.inputs[input.name]!;
    run = { runId, workflow: workflow.name, inputs, status: 'running', startedAt: Date.now(), updatedAt: Date.now(), steps: stepsMeta(workflow) };
  }
  saveRun(runsDir, run);

  const nodes = new Map<string, Node>();
  /** The commit and model this run works on: saved with each finished step, and checked on resume. */
  const env: RunEnvironment = { commit: options.projectRoot ? (options.commitOf ?? projectCommitOf)(options.projectRoot) : '', model: options.model ?? '' };
  /** Merge commits this run made into the project, saved on its steps: the project moving to one of them is not a change. */
  const ownCommits = new Set([...prior.values()].flatMap((record) => (record.mergeCommit ? [record.mergeCommit] : [])));
  for (const step of workflow.steps) {
    nodes.set(step.id, { name: step.id, step, children: [], expanded: false, state: 'waiting' });
  }
  const running = new Map<string, Promise<void>>();
  let paused = false;
  const approvals: Array<{ node: string; command: string; key: string }> = [];
  let resumeInMs: number | undefined;
  let resumeModel: { model?: string } | undefined;
  let ran = 0;
  let reused = 0;
  /** The model the last step that ran on a model was answered by. */
  let lastModel = '';
  const emit = (node: Node, state: NodeEventState, detail?: string, extra: Partial<WorkflowEvent> = {}) => onEvent?.({ runId, node: node.name, state, ...(detail ? { detail } : {}), ...extra });
  const dep = (name: string): Node | undefined => nodes.get(name);

  /** The key of a finished node or group: the step definition, its inputs, its item and the keys of what it waited for. */
  const keyOf = (node: Node): string => {
    const inputs = Object.fromEntries(node.step.inputs.map((name) => [name, run.inputs[name] ?? '']));
    const definition = { id: node.step.id, needs: node.step.needs, each: node.step.each ?? null, mode: node.step.mode, files: node.step.files ?? null, check: node.step.check, does: node.step.does, inputs };
    return hashOf({ definition, item: node.item === undefined ? null : node.item, deps: node.step.needs.map((name) => dep(name)?.key ?? '') });
  };

  const save = (node: Node, state: 'done' | 'failed' | 'stopped' | 'skipped') => {
    const record: NodeRecord = {
      node: node.name,
      step: node.step.id,
      key: node.key ?? '',
      state,
      finishedAt: Date.now(),
      ...(node.result !== undefined ? { result: node.result } : {}),
      ...(node.list ? { list: node.list } : {}),
      ...(node.branch ? { branch: node.branch } : {}),
      ...(node.changedFiles ? { changedFiles: node.changedFiles } : {}),
      ...(node.detail ? { detail: node.detail } : {}),
      commit: env.commit,
      model: env.model,
    };
    saveNode(runsDir, runId, record);
  };

  const refreshGroup = (group: Node) => {
    if (!group.expanded || group.state !== 'running') return;
    const kids = group.children.map((name) => nodes.get(name)!);
    if (kids.some((kid) => kid.state === 'waiting' || kid.state === 'running')) return;
    if (kids.some((kid) => kid.state === 'failed' || kid.state === 'skipped')) {
      group.state = 'failed';
      group.detail = kids.find((kid) => kid.state === 'failed')?.detail ?? 'an item did not finish';
    } else if (kids.some((kid) => kid.state === 'stopped')) group.state = 'stopped';
    else {
      group.state = 'done';
      group.result = kids.map((kid) => kid.result ?? '').join('\n\n');
    }
    group.key = hashOf(kids.map((kid) => kid.key ?? ''));
  };

  /** A step waiting on a step that failed or was skipped is skipped too. A stopped or paused step leaves its dependants waiting. */
  const skipBlocked = (): boolean => {
    let changed = false;
    for (const node of nodes.values()) {
      if (node.state !== 'waiting') continue;
      const blocker = node.step.needs.find((name) => dep(name)?.state === 'failed' || dep(name)?.state === 'skipped');
      if (!blocker) continue;
      node.state = 'skipped';
      node.detail = `needs ${blocker}, which did not finish`;
      save(node, 'skipped');
      emit(node, 'skipped', node.detail);
      changed = true;
    }
    return changed;
  };

  /** A per-item step whose list is ready gets one node per item. */
  const expandReady = (): boolean => {
    let changed = false;
    for (const group of [...nodes.values()]) {
      // An item shares its step's `each`, so only a node that is not itself an item is a group to expand.
      if (!group.step.each || group.group !== undefined || group.expanded || group.state !== 'waiting') continue;
      if (!group.step.needs.every((name) => dep(name)?.state === 'done')) continue;
      const list = dep(group.step.each)?.list ?? [];
      group.expanded = true;
      group.state = 'running';
      list.forEach((item, index) => {
        const name = `${group.name}.${index}`;
        nodes.set(name, { name, step: group.step, index, item, group: group.name, children: [], expanded: false, state: 'waiting' });
        group.children.push(name);
      });
      refreshGroup(group);
      changed = true;
    }
    return changed;
  };

  const conflicts = (node: Node): boolean => {
    if (node.step.mode !== 'write') return false;
    for (const name of running.keys()) {
      const other = nodes.get(name)!;
      if (other.step.mode === 'write' && filesOverlap(node.step.files, other.step.files)) return true;
    }
    return false;
  };

  /** Every writing step this step depends on, through read steps in between, each with its branch, in workflow order. */
  const sourcesOf = (node: Node): BaseSource[] => {
    const order = [...nodes.keys()];
    const found = new Map<string, BaseSource>();
    const seen = new Set<string>();
    const visit = (names: string[]) => {
      for (const name of names) {
        if (seen.has(name)) continue;
        seen.add(name);
        const earlier = dep(name);
        if (!earlier) continue;
        if (earlier.step.mode === 'write') {
          if (earlier.branch) found.set(name, { step: name, branch: earlier.branch, changedFiles: earlier.changedFiles ?? [] });
        } else visit(earlier.step.needs);
      }
    };
    visit(node.step.needs);
    return [...found.values()].sort((a, b) => order.indexOf(a.step) - order.indexOf(b.step));
  };

  /** The commit a step's copy starts from. Several writing steps are combined; when they cannot be, the step does not start. */
  const baseFor = (node: Node): BaseStart => {
    if (node.resumeFrom) return { ok: true, ref: node.resumeFrom, release: () => {} };
    const sources = sourcesOf(node);
    if (sources.length > 1 && !options.projectRoot) return { ok: false, reason: 'Could not combine the work of the steps it needs: there is no project folder.' };
    if (!options.projectRoot) return { ok: true, ...(sources[0] ? { ref: sources[0].branch } : {}), release: () => {} };
    return combineBranches(options.projectRoot, run.runId, sources);
  };

  /** Runs a step's command checks (or the workflow's final checks), in order, in one copy of `ref`, and reads the result. */
  const checkStep = async (label: string, ref: string | undefined, commands: string[]): Promise<CheckVerdict> => {
    const first = commands[0] ?? '';
    if (!options.projectRoot) return { ok: false, reason: `Failed: the check \`${first}\` needs a project folder to run in`, command: first };
    const copy = checks.copy(options.projectRoot, ref, label);
    if (!copy.ok) return { ok: false, reason: `Failed: the check \`${first}\` could not start: ${copy.reason}`, command: first };
    try {
      for (const command of commands) {
        const outcome: CommandCheckOutcome = await checks.run({ root: options.projectRoot, dir: copy.dir, command, approved: options.approved ?? [], ...(signal ? { signal } : {}) });
        if (outcome.status === 'passed') continue;
        if (outcome.status === 'needs_approval') return { ok: false, reason: `waiting for your OK to run \`${outcome.command}\``, command: outcome.command, approval: { command: outcome.command, key: outcome.key } };
        if (outcome.status === 'stopped') return { ok: false, reason: `Failed: \`${outcome.command}\` was stopped`, command: outcome.command };
        if (outcome.status === 'timed_out') return { ok: false, reason: `Failed: \`${outcome.command}\` ran longer than its time limit`, command: outcome.command };
        if (outcome.reason === 'no tests found') return { ok: false, reason: `Failed: no tests found by \`${outcome.command}\``, command: outcome.command, lines: outcome.lines };
        return { ok: false, reason: outcome.reason ? `Failed: \`${outcome.command}\`: ${outcome.reason}` : `Failed: \`${outcome.command}\` fails`, command: outcome.command, lines: outcome.lines };
      }
      return { ok: true };
    } finally {
      copy.release();
    }
  };

  /** The prompt of a repair try: the step's own instruction, then the check's last lines. */
  const repairPrompt = (prompt: string, command: string, lines: string[]): string =>
    `${prompt}\n\nYour last attempt did not pass its check, \`${command}\`. The last lines of its output:\n${lines.join('\n') || '(no output)'}\n\nFix the work so that the check passes.`;

  /** The workflow's final check, run on the branches of every writing step combined, before anything goes into the project. */
  const finalCheckOf = (works: Array<{ node: string; branch: string; changedFiles: string[] }>): Promise<CheckVerdict> | CheckVerdict => {
    const commands = workflow.finalChecks ?? [];
    const start = checks.combine(options.projectRoot!, runId, works.map((work) => ({ step: work.node, branch: work.branch, changedFiles: work.changedFiles })));
    if (!start.ok) return { ok: false, reason: start.reason };
    return checkStep('final-check', start.ref, commands).finally(() => start.release());
  };

  /**
   * A review's reply. One that starts with neither PASS nor FAIL is asked once more for one word; a reply that still says neither
   * fails the step. A reviewer that says FAIL, or that a result does not pass, is not asked again.
   */
  const reviewAgain = async (request: SubagentSpawnRequest): Promise<HelperReply> => {
    const first = await runner.spawn(request);
    if (!first.success || classifyVerdict(first.summary ?? '').verdict !== 'unclear') return first;
    return runner.spawn({ ...request, task: `${request.task}\n\nYour last reply did not start with PASS or FAIL. Reply with one word, PASS or FAIL, on the first line, then one line of reason.` });
  };

  const attemptStep = async (node: Node, prompt: string): Promise<Attempt> => {
    const start = baseFor(node);
    if (!start.ok) return { ok: false, reason: start.reason };
    try {
      return await attemptWith(node, prompt, start.ref, false, node.resumeFrom ? { branch: node.resumeFrom, files: node.resumeFiles ?? [] } : undefined);
    } finally {
      start.release();
    }
  };

  const attemptWith = async (node: Node, prompt: string, base: string | undefined, repaired = false, own?: OwnWork): Promise<Attempt> => {
    const writes = node.step.mode === 'write';
    let reply: HelperReply;
    try {
      reply = await runner.spawn({
        role: writes ? 'implementer' : 'explorer',
        task: prompt,
        readOnly: !writes,
        // A workflow step is one small task, and its check is its proof: it gets no loop journal, which would hold it open.
        disallowedTools: ['loop_journal'],
        ...(writes ? { isolation: 'worktree' as const, ownedFiles: node.step.files ?? [], approveWrites: true } : {}),
        // A read-only step that needs a writer reads a copy with that writer's work, since the merge happens at the end of the run.
        ...(!writes && base ? { isolation: 'worktree' as const } : {}),
        ...(base ? { baseBranch: base } : {}),
        ...(signal ? { signal } : {}),
      });
    } catch (error) {
      return { ok: false, reason: `Failed: ${error instanceof Error ? error.message : String(error)}`, ...typedFailure(undefined, error) };
    }
    if (writes) {
      const unsaved = !reply.branch && reply.success ? reply.unsaved : undefined;
      // A try that left its own earlier work as it was has nothing new to commit, so it names no branch. That work still counts.
      if (own) reply = { ...reply, branch: reply.branch ?? own.branch, changedFiles: [...new Set([...own.files, ...(reply.changedFiles ?? [])])], ...(reply.branch ? {} : { summary: withKeptWork(reply.summary ?? '', own.branch, own.files) }) };
      node.changedFiles = reply.changedFiles;
      if (unsaved) return { ok: false, reason: `Failed: the step's files could not be saved: ${unsaved}`, branch: reply.branch, typed: true, retryable: false };
    }
    const mine: OwnWork | undefined = reply.branch ? { branch: reply.branch, files: reply.changedFiles ?? [] } : undefined;
    if (!reply.success && reply.stalled && reply.branch) return stalledAttempt(node, reply);
    if (!reply.success) {
      const failure: Attempt = { ok: false, reason: reply.summary || 'Failed: no reason was given', branch: reply.branch, ...(reply.models ? { models: reply.models } : {}), ...typedFailure(reply) };
      // A helper that gave up after editing still gets the step's one repair try, when its command check fails. A limit is not a failed check.
      if (!writes || repaired || !reply.branch || node.step.check.kind !== 'command' || failure.limit || signal?.aborted) return failure;
      const commands = node.step.check.commands;
      const verdict = await checkStep(node.name, reply.branch, commands);
      if (verdict.ok || verdict.approval) return failure;
      emit(node, 'retrying', verdict.reason, { command: verdict.command ?? commands[0] ?? '', lines: verdict.lines ?? [] });
      return attemptWith(node, repairPrompt(prompt, verdict.command ?? commands[0] ?? '', verdict.lines ?? []), reply.branch, true, mine);
    }
    const text = reply.summary ?? '';
    let list: unknown[] | undefined;
    if (node.step.check.kind === 'list') {
      const parsed = parseList(text);
      if (!parsed) return { ok: false, reason: 'Failed: the step did not return a JSON list (up to 200 items)' };
      list = parsed;
    } else if (!text.trim()) return { ok: false, reason: 'Failed: the helper returned no result' };
    if (node.step.check.kind === 'command') {
      const commands = node.step.check.commands;
      const verdict = await checkStep(node.name, reply.branch ?? base, commands);
      const command = verdict.ok ? '' : verdict.command ?? commands[0] ?? '';
      if (!verdict.ok) {
        const failure: Attempt = { ok: false, reason: verdict.reason, branch: reply.branch, command: verdict.command ?? command, ...(verdict.lines ? { lines: verdict.lines } : {}), ...(verdict.approval ? { approval: verdict.approval } : {}) };
        // One repair try, from the same copy, for a step that can change files. A step that is waiting for approval, or stopped, does not get one.
        if (verdict.approval || !writes || repaired || signal?.aborted) return failure;
        emit(node, 'retrying', verdict.reason, { command, lines: verdict.lines ?? [] });
        return attemptWith(node, repairPrompt(prompt, command, verdict.lines ?? []), reply.branch ?? base, true, mine);
      }
    }
    if (node.step.check.kind === 'review') {
      let verdict: HelperReply;
      try {
        // The review reads the same copy the step read, so it sees the work the step made.
        verdict = await reviewAgain({ role: 'critic', task: reviewPrompt(node.step.id, node.step.check.what, text), readOnly: true, disallowedTools: ['loop_journal'], ...(base ? { isolation: 'worktree' as const, baseBranch: base } : {}), ...(signal ? { signal } : {}) });
      } catch (error) {
        return { ok: false, reason: `Failed: the check could not run: ${error instanceof Error ? error.message : String(error)}`, ...typedFailure(undefined, error) };
      }
      if (!verdict.success) return { ok: false, reason: verdict.summary || 'Failed: the check could not run', ...typedFailure(verdict) };
      const judged = verdictOf(verdict.summary ?? '');
      if (!judged.pass) return { ok: false, reason: `Failed: the check did not pass: ${judged.reason}` };
    }
    return { ok: true, result: text, ...(list ? { list } : {}), ...(reply.branch ? { branch: reply.branch } : {}), ...(reply.changedFiles ? { changedFiles: reply.changedFiles } : {}), ...(reply.models ? { models: reply.models } : {}) };
  };

  /**
   * A writing helper that went quiet after its edit. It did not finish, so nothing is taken on its word: the step's own review
   * decides, on the copy that holds its edits. Without a review check, or when the review fails, the step failed and its branch is named.
   */
  const stalledAttempt = async (node: Node, reply: HelperReply): Promise<Attempt> => {
    const branch = reply.branch!;
    const kept = `Its edits are kept on branch ${branch}, so the step can be run again from there.`;
    if (node.step.check.kind === 'command') {
      const verdict = await checkStep(node.name, branch, node.step.check.commands);
      if (!verdict.ok) return { ok: false, reason: `Stopped early, and ${verdict.reason.replace(/^Failed: /, '')}. ${kept}`, stalled: true, branch, command: verdict.command, ...(verdict.lines ? { lines: verdict.lines } : {}) };
      return { ok: true, result: reply.summary ?? '', branch, ...(reply.changedFiles ? { changedFiles: reply.changedFiles } : {}), endedEarly: true };
    }
    if (node.step.check.kind !== 'review') return { ok: false, reason: `Stopped early, and the step has no check to confirm its work. ${kept}`, stalled: true, branch };
    let verdict: HelperReply;
    try {
      verdict = await reviewAgain({ role: 'critic', task: reviewPrompt(node.step.id, node.step.check.what, reply.summary ?? ''), readOnly: true, disallowedTools: ['loop_journal'], isolation: 'worktree', baseBranch: branch, ...(signal ? { signal } : {}) });
    } catch (error) {
      return { ok: false, reason: `Stopped early, and its check could not run: ${error instanceof Error ? error.message : String(error)}. ${kept}`, stalled: true, branch };
    }
    const judged = verdict.success ? verdictOf(verdict.summary ?? '') : { pass: false, reason: verdict.summary || 'the check could not run' };
    if (!judged.pass) return { ok: false, reason: `Stopped early, and the check did not pass: ${judged.reason}. ${kept}`, stalled: true, branch };
    return { ok: true, result: reply.summary ?? '', branch, ...(reply.changedFiles ? { changedFiles: reply.changedFiles } : {}), endedEarly: true };
  };

  const promptFor = (node: Node): string => {
    const results: Record<string, string> = {};
    for (const name of node.step.results) results[name] = dep(name)?.result ?? '';
    const group = node.group ? dep(node.group) : undefined;
    const rendered = renderPrompt({
      step: node.step,
      inputs: run.inputs,
      results,
      ...(node.group !== undefined ? { item: { value: node.item, index: node.index ?? 0, total: group?.children.length ?? 0 } } : {}),
    });
    return node.resumeFrom ? `${rendered}\n\nAn earlier run of this step stopped or failed. Its edits are already in your copy: continue from them rather than starting over.` : rendered;
  };

  const execute = async (node: Node): Promise<void> => {
    ran += 1;
    const prompt = promptFor(node);
    let attempt = await attemptStep(node, prompt);
    if (!attempt.ok && !attempt.stalled && (attempt.limit || attempt.retryable || (!attempt.typed && isRetryable(attempt.reason))) && !signal?.aborted) {
      emit(node, 'retrying', attempt.reason);
      attempt = await attemptStep(node, prompt);
    }
    const extra = (failure: Attempt): Partial<WorkflowEvent> => (failure.ok ? {} : { ...(failure.command ? { command: failure.command } : {}), ...(failure.lines ? { lines: failure.lines } : {}) });
    // The model that answered is said when it changes from the last step's, so a run on one model says it once.
    const servedBy = attempt.models?.length ? attempt.models.join(', ') : '';
    const modelChange: Partial<WorkflowEvent> = servedBy && servedBy !== lastModel ? { model: servedBy } : {};
    if (servedBy) lastModel = servedBy;
    if (attempt.ok) {
      node.state = 'done';
      node.result = attempt.result;
      node.list = attempt.list;
      node.branch = attempt.branch;
      node.changedFiles = attempt.changedFiles;
      node.detail = attempt.endedEarly ? 'ended early, check passed' : undefined;
      save(node, 'done');
      emit(node, 'done', node.detail, modelChange);
    } else if (signal?.aborted) {
      node.state = 'stopped';
      node.detail = attempt.reason;
      node.branch = attempt.branch;
      save(node, 'stopped');
      emit(node, 'stopped', attempt.reason, extra(attempt));
    } else if (attempt.approval) {
      // Kept as stopped, with its branch: Resume starts it again from its own work, once the command is approved.
      // Stopped rather than waiting, so this run does not start it again.
      node.state = 'stopped';
      node.detail = `waiting for your OK to run ${attempt.approval.command}`;
      node.branch = attempt.branch;
      approvals.push({ node: node.name, command: attempt.approval.command, key: attempt.approval.key });
      save(node, 'stopped');
      emit(node, 'stopped', node.detail, { command: attempt.approval.command, approve: attempt.approval.key });
    } else if (attempt.limit || (!attempt.typed && isLimit(attempt.reason))) {
      // Left waiting, not failed: Resume starts it, and what depends on it, from here.
      node.state = 'waiting';
      const missing = attempt.limit?.kind === 'model_missing';
      node.detail = missing ? missingModelSentence(attempt.limit?.model) : `paused by a limit: ${attempt.reason}`;
      paused = true;
      const wait = attempt.limit?.waitMs;
      if (wait !== undefined) resumeInMs = resumeInMs === undefined ? wait : Math.min(resumeInMs, wait);
      if (missing) resumeModel = { ...(attempt.limit?.model ? { model: attempt.limit.model } : {}) };
      emit(node, 'stopped', node.detail);
    } else {
      node.state = 'failed';
      node.detail = attempt.reason;
      node.branch = attempt.branch;
      save(node, 'failed');
      emit(node, 'failed', attempt.reason, { ...extra(attempt), ...modelChange });
    }
    if (node.group) refreshGroup(dep(node.group)!);
  };

  /** Starts ready steps up to the limit. Returns true when a finished step was reused, so the caller looks again. */
  const startReady = (): boolean => {
    let reusedAny = false;
    for (const node of nodes.values()) {
      if (running.size >= maxParallel || paused || signal?.aborted) break;
      if (node.state !== 'waiting' || (node.step.each && !node.group)) continue;
      if (!node.step.needs.every((name) => dep(name)?.state === 'done')) continue;
      node.key = keyOf(node);
      const saved = prior.get(node.name);
      // A step that failed or stopped with its own branch starts again from that branch, when nothing it waits for has changed.
      if (saved && saved.state !== 'done' && saved.key === node.key && saved.branch) {
        node.resumeFrom = saved.branch;
        node.resumeFiles = saved.changedFiles;
      }
      // A finished step saved on another commit or model runs again, and says why. One whose work is already in the project is kept,
      // and so is any step that may act: it could have pushed or sent something, which must not happen twice. Only a step that reads is repeated.
      const why = saved && saved.state === 'done' && saved.key === node.key ? envChangeReason(saved, env, ownCommits) : null;
      if (saved && saved.state === 'done' && saved.key === node.key && (!why || saved.mergeCommit || node.step.mode === 'write')) {
        node.state = 'done';
        node.result = saved.result;
        node.list = saved.list;
        node.branch = saved.branch;
        node.changedFiles = saved.changedFiles;
        reused += 1;
        if (node.group) refreshGroup(dep(node.group)!);
        emit(node, 'reused', why ? (saved.mergeCommit ? 'kept: its work is already in the project' : `kept from before: ${why}, but this step may have pushed or sent something, so it is not repeated`) : undefined);
        reusedAny = true;
        continue;
      }
      if (conflicts(node)) continue;
      node.state = 'running';
      emit(node, 'running', why ? `runs again: ${why}` : undefined);
      const started = execute(node).finally(() => running.delete(node.name));
      running.set(node.name, started);
    }
    return reusedAny;
  };

  const stopWaiting = () => {
    for (const node of nodes.values()) {
      if (node.state !== 'waiting') continue;
      node.state = 'stopped';
      node.detail = 'stopped before it started';
      save(node, 'stopped');
      emit(node, 'stopped', node.detail);
    }
  };

  for (;;) {
    if (signal?.aborted) stopWaiting();
    let changed = true;
    while (changed) {
      changed = skipBlocked();
      if (expandReady()) changed = true;
      if (startReady()) changed = true;
    }
    if (running.size === 0) break;
    await Promise.race([...running.values()]);
  }
  for (const group of nodes.values()) if (group.step.each && !group.group) refreshGroup(group);

  const settled = [...nodes.values()].every((node) => node.state === 'done');
  const failed = [...nodes.values()].some((node) => node.state === 'failed' || node.state === 'skipped');
  let status: RunStatus = settled ? 'done' : signal?.aborted ? 'stopped' : paused ? 'paused_limit' : failed ? 'failed' : 'stopped';
  // Write steps' work comes back on branches. It is merged here, in order, so the person gets it; a branch that cannot be merged is held and named.
  const works = [...nodes.values()].filter((node) => node.state === 'done' && node.branch).map((node) => ({ node: node.name, branch: node.branch!, changedFiles: node.changedFiles ?? [] }));
  let merge: MergeEnd | undefined;
  if (options.projectRoot && works.length && (status === 'done' || status === 'failed')) {
    // The final check runs on the combined result first. When it fails, or waits for approval, nothing goes into the project.
    const verdict = workflow.finalChecks?.length ? await finalCheckOf(works) : { ok: true as const };
    if (!verdict.ok) {
      const why = verdict.approval ? `the final check waits for your OK to run ${verdict.approval.command}` : `the final check did not pass: ${verdict.reason}`;
      merge = { merged: [], files: [], commits: [], held: works.map((work) => ({ node: work.node, branch: work.branch, reason: `${why}, so nothing was merged` })) };
      if (verdict.approval) approvals.push({ node: 'final-check', command: verdict.approval.command, key: verdict.approval.key });
      onEvent?.({ runId, node: 'final-check', state: verdict.approval ? 'stopped' : 'failed', detail: why, ...(verdict.command ? { command: verdict.command } : {}), ...(verdict.lines ? { lines: verdict.lines } : {}), ...(verdict.approval ? { approve: verdict.approval.key } : {}) });
      status = verdict.approval ? 'stopped' : 'failed';
    } else {
      merge = await mergeWorkBranches(options.projectRoot, works, options.mergeDeps);
      // Each merged node keeps its merge commit on its record, so undo reverts those exact commits after a restart.
      for (const item of merge.commits) {
        const stored = loadRun(runsDir, runId)?.nodes.get(item.node);
        if (stored) saveNode(runsDir, runId, { ...stored, mergeCommit: item.sha });
      }
      for (const held of merge.held) {
        onEvent?.({ runId, node: held.node, state: 'failed', detail: `held, not merged (${held.branch}): ${held.reason}` });
      }
      if (merge.held.length) status = 'failed';
    }
  }
  run.status = status;
  saveRun(runsDir, run);

  const outcome: NodeOutcome[] = [...nodes.values()].map((node) => ({
    node: node.name,
    state: node.state === 'waiting' || node.state === 'running' ? 'pending' : node.state,
    ...(node.detail ? { detail: node.detail } : {}),
  }));
  return { runId, status, nodes: outcome, ran, reused, ...(merge ? { merge } : {}), ...(approvals.length ? { approvals } : {}), ...(status === 'paused_limit' && resumeInMs !== undefined ? { resumeInMs } : {}), ...(status === 'paused_limit' && resumeModel ? { resumeModel } : {}) };
}

export interface RunToEndOptions {
  /** Waits this long, or returns early when the signal stops. Injected so tests do not sleep. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** A stated reset further away than this is not waited for: the run stays paused. Default 6 hours. */
  maxWaitMs?: number;
  /** Resumes allowed after limits in one go. Default 10. */
  maxResumes?: number;
  onWait?: (ms: number, info?: { kind: 'model_missing'; model?: string; long: boolean }) => void;
  /** A model has been missing for six hours: told once, and the run tries hourly from then on. */
  onLongOutage?: (info: { model?: string }) => void;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve();
    });
  });

/**
 * Runs a workflow and, when a limit paused it with a stated reset, waits for that reset and resumes by itself, showing the
 * wait. A limit with no stated reset, or a reset too far away, leaves the run paused for the person to Resume.
 */
export async function runWorkflowToEnd(options: WorkflowOptions, end: RunToEndOptions = {}): Promise<WorkflowOutcome> {
  const sleep = end.sleep ?? defaultSleep;
  const maxWait = end.maxWaitMs ?? 6 * 60 * 60_000;
  const maxResumes = end.maxResumes ?? 10;
  let outcome = await runWorkflow(options);
  let missingMs = 0;
  let told = false;
  let resumes = 0;
  while (outcome.status === 'paused_limit' && outcome.resumeInMs !== undefined && !options.signal?.aborted) {
    if (outcome.resumeModel) {
      // A model no key can call comes back by itself: five minutes at a time, then hourly after six hours, and told once then.
      const next = modelMissingWait(missingMs);
      if (next.long && !told) {
        told = true;
        end.onLongOutage?.(outcome.resumeModel);
      }
      missingMs += next.waitMs;
      end.onWait?.(next.waitMs, { kind: 'model_missing', ...outcome.resumeModel, long: next.long });
      await sleep(next.waitMs, options.signal);
    } else {
      if (outcome.resumeInMs > maxWait || resumes >= maxResumes) break;
      resumes += 1;
      end.onWait?.(outcome.resumeInMs);
      await sleep(outcome.resumeInMs, options.signal);
    }
    if (options.signal?.aborted) break;
    outcome = await runWorkflow({ ...options, resume: outcome.runId });
  }
  return outcome;
}

import { createHash } from 'node:crypto';
import { MAX_INSTRUCTION_CHARS } from './workflowFormat';
import { draftWorkflowText } from './workflowDraft';
import type { NodeRecord, RunRecord, StepMeta } from './workflowStore';

/**
 * Drafts a workflow from an ordinary run's helpers, as the run's stored events recorded them: each helper's start (its role,
 * brief and files) and its finish. The helpers are kept in the order they started, each waiting for the one before it, so the
 * draft follows what happened. Only helpers that finished successfully become steps.
 */

export interface StoredEventLike {
  type: string;
  payload: unknown;
  createdAt: number;
}

interface HelperStart {
  id: string;
  role: string;
  task: string;
  readOnly: boolean;
  files: string[];
  startedAt: number;
}

export function helpersOfRun(events: StoredEventLike[]): HelperStart[] {
  const starts = new Map<string, HelperStart>();
  const done = new Set<string>();
  for (const event of events) {
    const payload = (event.payload && typeof event.payload === 'object' ? event.payload : {}) as Record<string, unknown>;
    const id = typeof payload.helperId === 'string' ? payload.helperId : '';
    if (!id) continue;
    if (event.type === 'subagent.started' && typeof payload.task === 'string') {
      starts.set(id, {
        id,
        role: typeof payload.role === 'string' ? payload.role : 'helper',
        task: payload.task,
        readOnly: payload.readOnly !== false,
        files: Array.isArray(payload.files) ? payload.files.filter((file): file is string => typeof file === 'string') : [],
        startedAt: event.createdAt,
      });
    } else if (event.type === 'subagent.completed' && payload.success === true && payload.state === 'done') {
      done.add(id);
    }
  }
  return [...starts.values()].filter((helper) => done.has(helper.id)).sort((a, b) => a.startedAt - b.startedAt);
}

/** A step id from a helper's role: lowercase letters, digits and hyphens, unique within the draft. */
function stepIds(helpers: HelperStart[]): string[] {
  const used = new Set<string>();
  return helpers.map((helper) => {
    const base = helper.role.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'helper';
    const stem = /^[a-z]/.test(base) ? base : `helper-${base}`;
    let id = stem;
    for (let n = 2; used.has(id); n += 1) id = `${stem}-${n}`;
    used.add(id);
    return id;
  });
}

export function draftFromRunHelpers(events: StoredEventLike[], runId: string, name: string, description: string): { text: string; problems: string[]; helpers: number } {
  const helpers = helpersOfRun(events);
  const ids = stepIds(helpers);
  const steps: StepMeta[] = helpers.map((helper, index) => ({
    id: ids[index]!,
    // Each step waits for the one before it: the order the helpers actually ran in.
    needs: index > 0 ? [ids[index - 1]!] : [],
    mode: helper.readOnly ? 'read' : 'write',
    ...(helper.files.length ? { files: helper.files } : {}),
    check: { kind: 'text' },
    does: helper.task.slice(0, MAX_INSTRUCTION_CHARS),
    inputs: [],
  }));
  const run: RunRecord = { runId, workflow: name, inputs: {}, status: 'done', startedAt: helpers[0]?.startedAt ?? 0, updatedAt: helpers.at(-1)?.startedAt ?? 0, steps };
  const nodes = new Map<string, NodeRecord>(
    steps.map((step, index) => [step.id, { node: step.id, step: step.id, key: '', state: 'done', result: '', finishedAt: helpers[index]!.startedAt }]),
  );
  const draft = draftWorkflowText({ run, nodes, name, description });
  return { ...draft, helpers: helpers.length };
}

/** A default name for a draft from a run: `run-` and six letters of its id, so two runs do not suggest the same name. */
export function defaultNameForRun(runId: string): string {
  return `run-${createHash('sha256').update(runId).digest('hex').slice(0, 6)}`;
}

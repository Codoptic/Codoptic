import { projectStatePath } from '../../projectStateDir';
import { parseWorkflowCall } from './workflowCall';
import { resolveWorkflows, userWorkflowsRoot, type WorkflowFile } from './workflowFiles';

/**
 * Turns a chat message into a workflow action, with no model involved: list them, ask one question for a missing input,
 * or run one. The question carries what it still needs in a hidden marker, so the person's next message fills it after a
 * restart too. Returns null when the message is not about a workflow at all.
 */

export interface WorkflowRunCall {
  workflow: WorkflowFile;
  inputs: Record<string, string>;
  resume?: string;
  rerunFrom?: string;
}

export type FlowPlan = { kind: 'answer'; text: string } | { kind: 'run'; call: WorkflowRunCall };

const PENDING = /<!-- workflow-pending (\{[\s\S]*?\}) -->/;

/** Where this project's workflow runs are kept: the project's own state folder, so they sit with its other run state. */
export function workflowRunsDir(projectRoot: string): string {
  return projectStatePath(projectRoot, 'workflow-runs');
}

function questionFor(name: string, missing: string[], inputs: Record<string, string>): string {
  const marker = `<!-- workflow-pending ${JSON.stringify({ name, inputs })} -->`;
  return `What ${missing[0]} should /${name} use? Send it as your next message.\n${marker}`;
}

function listText(workflows: WorkflowFile[]): string {
  if (!workflows.length) return 'There are no saved workflows yet. Put one in .codoptic/workflows (in a trusted project) or in ~/.codoptic/workflows.';
  return ['Saved workflows:', ...workflows.map((item) => `- /${item.name}${item.workflow.inputs.length ? ` ${item.workflow.inputs.map((input) => `${input.name}=…`).join(' ')}` : ''}: ${item.description}`)].join('\n');
}

export async function planWorkflowFlow(options: {
  typed: string;
  /** The assistant message just before this one, which may hold a question from a workflow. */
  previousAssistant: string;
  projectRoot: string;
  projectTrusted: boolean;
  userRoot?: string;
}): Promise<FlowPlan | null> {
  const { workflows } = await resolveWorkflows({ projectRoot: options.projectRoot, projectTrusted: options.projectTrusted, userRoot: options.userRoot ?? userWorkflowsRoot() }).catch(() => ({ workflows: [] as WorkflowFile[] }));
  const typed = options.typed.trim();
  const pending = !typed.startsWith('/') ? PENDING.exec(options.previousAssistant) : null;
  if (pending) {
    const saved = parseSaved(pending[1]!);
    const workflow = saved && workflows.find((item) => item.name === saved.name);
    if (saved && workflow) {
      const inputs: Record<string, string> = { ...saved.inputs };
      const missing = workflow.workflow.inputs.filter((input) => input.required && !(inputs[input.name] ?? '').trim()).map((input) => input.name);
      const words: string[] = [];
      for (const token of typed.split(/\s+/).filter(Boolean)) {
        const named = /^([a-z][a-z0-9_]*)=(.*)$/.exec(token);
        if (named && workflow.workflow.inputs.some((input) => input.name === named[1])) inputs[named[1]!] = named[2]!;
        else words.push(token);
      }
      if (words.length && missing[0]) inputs[missing[0]] = words.join(' ');
      const still = workflow.workflow.inputs.filter((input) => input.required && !(inputs[input.name] ?? '').trim()).map((input) => input.name);
      if (still.length) return { kind: 'answer', text: questionFor(saved.name, still, inputs) };
      return { kind: 'run', call: { workflow, inputs } };
    }
  }

  const call = parseWorkflowCall(typed, workflows);
  if (!call) return null;
  if (call.kind === 'list') return { kind: 'answer', text: listText(workflows) };
  if (call.kind === 'refused') {
    if (call.missing.length) return { kind: 'answer', text: questionFor(call.name, call.missing, call.inputs) };
    return { kind: 'answer', text: `/${call.name} was not started: ${call.reason}.` };
  }
  return { kind: 'run', call: { workflow: call.workflow, inputs: call.inputs, ...(call.resume !== undefined ? { resume: call.resume } : {}), ...(call.rerunFrom !== undefined ? { rerunFrom: call.rerunFrom } : {}) } };
}

function parseSaved(text: string): { name: string; inputs: Record<string, string> } | null {
  try {
    const value = JSON.parse(text) as { name?: unknown; inputs?: unknown };
    if (typeof value.name !== 'string' || !value.inputs || typeof value.inputs !== 'object') return null;
    return { name: value.name, inputs: Object.fromEntries(Object.entries(value.inputs as Record<string, unknown>).filter((entry): entry is [string, string] => typeof entry[1] === 'string')) };
  } catch {
    return null;
  }
}

import { projectStatePath } from '../../projectStateDir';
import { draftWorkflowText, offerSave } from './workflowDraft';
import { parseWorkflowCall } from './workflowCall';
import { resolveWorkflows, saveWorkflowFile, userWorkflowsRoot, type WorkflowFile } from './workflowFiles';
import { loadRun, RUN_ID } from './workflowStore';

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
const SAVE_PENDING = /<!-- workflow-save-pending (\{[\s\S]*?\}) -->/;
const SAVE_CALL = /^\/save-workflow\s+(\S+)\s*$/;
const NAME = /^[a-z][a-z0-9-]{1,40}$/;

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
  const saved = await saveDraftFlow(typed, options);
  if (saved) return saved;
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

/**
 * Saving a finished workflow run as a workflow: `/save-workflow <runId>` shows the draft Codoptic makes from what the run did,
 * and the next message saves it under the name given (yes keeps the suggested name). The file goes to the project's
 * workflow folder, and an existing name is never overwritten.
 */
async function saveDraftFlow(typed: string, options: { previousAssistant: string; projectRoot: string }): Promise<FlowPlan | null> {
  const call = SAVE_CALL.exec(typed);
  const pendingSave = !typed.startsWith('/') ? SAVE_PENDING.exec(options.previousAssistant) : null;
  if (!call && !pendingSave) return null;
  if (call) {
    const runId = call[1]!;
    if (!RUN_ID.test(runId)) return { kind: 'answer', text: `"${runId.slice(0, 40)}" is not a workflow run id.` };
    const loaded = loadRun(workflowRunsDir(options.projectRoot), runId);
    if (!loaded) return { kind: 'answer', text: `There is no workflow run ${runId} in this project.` };
    const offer = offerSave(loaded.run, loaded.nodes);
    if (!offer.offer) return { kind: 'answer', text: `Only a finished run with two or more helper steps can be saved as a workflow. This run has ${offer.helpers} finished.` };
    const name = `${loaded.run.workflow}-copy`;
    const draft = draftWorkflowText({ run: loaded.run, nodes: loaded.nodes, name, description: `Saved from a run of /${loaded.run.workflow}.` });
    const marker = `<!-- workflow-save-pending ${JSON.stringify({ runId, name })} -->`;
    const problems = draft.problems.length ? `\nSome steps could not be kept: ${draft.problems.join('; ')}.` : '';
    return { kind: 'answer', text: `Draft of /${name}:\n\n\`\`\`markdown\n${draft.text}\`\`\`${problems}\nReply yes to save it to .codoptic/workflows/${name}.md, or send another name.\n${marker}` };
  }
  const saved = parseSavedSave(pendingSave![1]!);
  if (!saved) return null;
  const word = typed.toLowerCase();
  const name = word === 'yes' || word === 'y' ? saved.name : typed;
  if (!NAME.test(name)) return { kind: 'answer', text: `Reply yes to save as ${saved.name}, or send a name of lowercase letters, digits and hyphens.` };
  const loaded = loadRun(workflowRunsDir(options.projectRoot), saved.runId);
  if (!loaded) return { kind: 'answer', text: `The run ${saved.runId} is no longer there, so nothing was saved.` };
  const draft = draftWorkflowText({ run: loaded.run, nodes: loaded.nodes, name, description: `Saved from a run of /${loaded.run.workflow}.` });
  const result = await saveWorkflowFile(options.projectRoot, name, draft.text);
  if (!result.ok) return { kind: 'answer', text: `Not saved: ${result.reason}.` };
  return { kind: 'answer', text: `Saved /${name} to ${PROJECT_WORKFLOW_DIR_NOTE}${name}.md. Type /${name} to run it.` };
}

const PROJECT_WORKFLOW_DIR_NOTE = '.codoptic/workflows/';

function parseSavedSave(text: string): { runId: string; name: string } | null {
  try {
    const value = JSON.parse(text) as { runId?: unknown; name?: unknown };
    return typeof value.runId === 'string' && typeof value.name === 'string' ? { runId: value.runId, name: value.name } : null;
  } catch {
    return null;
  }
}

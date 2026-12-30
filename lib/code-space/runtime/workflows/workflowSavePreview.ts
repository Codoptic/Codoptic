import { parseWorkflow, WORKFLOW_NAME, MAX_INSTRUCTION_CHARS } from './workflowFormat';
import { defaultNameForRun, helpersOfRun, type StoredEventLike } from './workflowFromRun';

/**
 * The preview shown before a run's helpers are saved as a workflow: each finished helper as one step, in the words it was
 * given, with a name the person can change and an order they can change. The workflow file is built from the steps as the
 * person left them, and checked with the same parser as any workflow file, so a name or order that cannot run is refused
 * before it is saved.
 */

export interface PreviewStep {
  id: string;
  /** What the helper was asked to do, in the person's own words. */
  does: string;
  mode: 'read' | 'write';
  files: string[];
}

export interface SavePreview {
  suggestedName: string;
  steps: PreviewStep[];
}

/** A step name from a helper's role: lowercase letters, digits and hyphens, unique within the preview. */
function stepName(role: string, used: Set<string>): string {
  const base = role.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'step';
  const stem = /^[a-z]/.test(base) ? base : `step-${base}`;
  let id = stem;
  for (let n = 2; used.has(id); n += 1) id = `${stem}-${n}`;
  used.add(id);
  return id;
}

/** The preview of an ordinary run: its finished helpers, in the order they started. */
export function previewFromRun(events: StoredEventLike[], runId: string): SavePreview {
  const used = new Set<string>();
  const steps = helpersOfRun(events).map((helper) => ({
    id: stepName(helper.role, used),
    does: helper.task.replace(/\s+/g, ' ').trim().slice(0, MAX_INSTRUCTION_CHARS),
    mode: helper.readOnly ? ('read' as const) : ('write' as const),
    files: helper.files,
  }));
  return { suggestedName: defaultNameForRun(runId), steps };
}

/**
 * The workflow file for the steps as the person arranged them. Each step waits for the one before it in the order given.
 * Problems (a bad name, a repeated step name, an empty step) come back instead of a file that would be refused later.
 */
export function workflowTextFromPreview(input: { name: string; description: string; steps: PreviewStep[] }): { text: string; problems: string[] } {
  const problems: string[] = [];
  if (!WORKFLOW_NAME.test(input.name)) problems.push(`the name "${input.name.slice(0, 40)}" must be lowercase letters, digits and hyphens`);
  if (!input.steps.length) problems.push('there is no step to save');
  const seen = new Set<string>();
  for (const step of input.steps) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(step.id)) problems.push(`the step name "${step.id.slice(0, 40)}" must start with a letter and use lowercase letters, digits and hyphens`);
    if (seen.has(step.id)) problems.push(`the step name "${step.id}" is used twice`);
    seen.add(step.id);
    if (!step.does.trim()) problems.push(`the step "${step.id}" has no words to follow`);
  }
  const lines = ['---', `name: ${input.name}`, `description: ${input.description.replace(/\s+/g, ' ').trim()}`, '---', ''];
  input.steps.forEach((step, index) => {
    lines.push(`## ${step.id}`);
    if (index > 0) lines.push(`- needs: ${input.steps[index - 1]!.id}`);
    if (step.mode === 'write') lines.push('- mode: write');
    if (step.files.length) lines.push(`- files: ${step.files.join(', ')}`);
    lines.push(step.does.trim(), '');
  });
  const text = `${lines.join('\n').replace(/\n+$/, '')}\n`;
  const parsed = parseWorkflow(text);
  if (!parsed.ok) problems.push(...parsed.errors.map((error) => `line ${error.line}: ${error.reason}`));
  return { text, problems };
}

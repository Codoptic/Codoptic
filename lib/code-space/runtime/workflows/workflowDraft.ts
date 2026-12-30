import { parseWorkflow, WORKFLOW_NAME, type WorkflowStep } from './workflowFormat';
import { describeProblems } from './workflowFiles';
import type { NodeRecord, RunRecord } from './workflowStore';

/**
 * Drafts a workflow file from a finished run: the steps that finished, as they ran, with their needs, modes, files and
 * checks. A step that failed, stopped or was skipped is left out. The draft is checked with the same parser as any file,
 * and its problems are returned, so it is never offered for saving while it would be refused.
 */

export function draftWorkflowText(options: { run: RunRecord; nodes: Map<string, NodeRecord>; name: string; description: string }): { text: string; problems: string[] } {
  const { run, nodes } = options;
  const records = [...nodes.values()];
  const finished = run.steps.filter((meta) => {
    const mine = records.filter((record) => record.step === meta.id);
    return mine.length > 0 && mine.every((record) => record.state === 'done');
  });
  const kept = new Set(finished.map((meta) => meta.id));
  const inputs = [...new Set(finished.flatMap((meta) => meta.inputs))];
  const lines = ['---', `name: ${options.name}`, `description: ${options.description.replace(/\s+/g, ' ').trim()}`];
  if (inputs.length) lines.push(`inputs: ${inputs.join(', ')}`);
  lines.push('---', '');
  for (const meta of finished) {
    const step: Pick<WorkflowStep, 'id'> & { needs: string[]; each?: string } = { id: meta.id, needs: meta.needs.filter((id) => kept.has(id) && id !== meta.each), each: meta.each };
    lines.push(`## ${meta.id}`);
    if (step.needs.length) lines.push(`- needs: ${step.needs.join(', ')}`);
    if (meta.each) lines.push(`- each: ${meta.each}`);
    if (meta.mode === 'write') lines.push('- mode: write');
    if (meta.files?.length) lines.push(`- files: ${meta.files.join(', ')}`);
    if (meta.check.kind === 'list') lines.push('- check: list');
    if (meta.check.kind === 'review') lines.push(`- check: review: ${meta.check.what.replace(/\s+/g, ' ').trim()}`);
    if (meta.check.kind === 'command') for (const command of meta.check.commands) lines.push(`- check: command: ${command.replace(/\s+/g, ' ').trim()}`);
    lines.push(meta.does.trim(), '');
  }
  const text = `${lines.join('\n').replace(/\n+$/, '')}\n`;
  const parsed = parseWorkflow(text);
  const problems = parsed.ok ? [] : [describeProblems(parsed.errors)];
  if (!WORKFLOW_NAME.test(options.name)) problems.push(`the name "${options.name}" must be lowercase letters, digits and hyphens`);
  return { text, problems };
}

/** Whether to offer "save this as a workflow" after a run: it finished, and several helpers did steps in it. */
export function offerSave(run: RunRecord, nodes: Map<string, NodeRecord>): { offer: boolean; helpers: number } {
  const helpers = [...nodes.values()].filter((record) => record.state === 'done').length;
  return { offer: run.status === 'done' && helpers >= 2, helpers };
}

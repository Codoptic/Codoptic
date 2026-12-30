import type { WorkflowFile } from './workflowFiles';

/**
 * Reads a message that calls a workflow: `/workflows` lists them, and `/<name> <words>` runs one. The words go to the first
 * input the workflow declares, and `name=value` sets a named input. A message that names no workflow returns null, so the
 * commands and skills handle it as before.
 */

export type WorkflowCall =
  | { kind: 'list' }
  | { kind: 'run'; workflow: WorkflowFile; inputs: Record<string, string> }
  | { kind: 'refused'; name: string; reason: string };

const CALL = /^\/([a-z][a-z0-9-]{0,63})(?:\s+([\s\S]*))?$/;

export function parseWorkflowCall(text: string, workflows: WorkflowFile[]): WorkflowCall | null {
  const match = CALL.exec(text.trim());
  if (!match) return null;
  const name = match[1]!;
  const rest = (match[2] ?? '').trim();
  const found = workflows.find((item) => item.name === name);
  if (!found) return name === 'workflows' && !rest ? { kind: 'list' } : null;

  const declared = found.workflow.inputs;
  const inputs: Record<string, string> = {};
  const words: string[] = [];
  for (const token of rest.split(/\s+/).filter(Boolean)) {
    const named = /^([a-z][a-z0-9_]*)=(.*)$/.exec(token);
    if (named && declared.some((input) => input.name === named[1])) inputs[named[1]!] = named[2]!;
    else words.push(token);
  }
  if (words.length) {
    const first = declared.find((input) => inputs[input.name] === undefined);
    if (!first) return { kind: 'refused', name, reason: 'this workflow takes no more words; give its inputs as name=value' };
    inputs[first.name] = words.join(' ');
  }
  const missing = declared.filter((input) => input.required && !(inputs[input.name] ?? '').trim());
  if (missing.length) {
    const shape = missing.map((input) => `${input.name}=…`).join(' ');
    return { kind: 'refused', name, reason: `needs ${shape}. Type /${name} ${shape}` };
  }
  return { kind: 'run', workflow: found, inputs };
}

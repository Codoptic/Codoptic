import type { WorkflowFile } from './workflowFiles';
import { RUN_ID } from './workflowStore';

/**
 * Reads a message that calls a workflow: `/workflows` lists them, and `/<name> <words>` runs one. The words go to the first
 * input the workflow declares, and `name=value` sets a named input. `run=<id>` resumes that run, and `from=<step>` with it
 * runs again from that step. A message that names no workflow returns null, so the commands and skills handle it as before.
 */

export type WorkflowCall =
  | { kind: 'list' }
  | { kind: 'run'; workflow: WorkflowFile; inputs: Record<string, string>; resume?: string; rerunFrom?: string }
  | { kind: 'refused'; name: string; reason: string; missing: string[]; inputs: Record<string, string>; workflow: WorkflowFile };

const CALL = /^\/([a-z][a-z0-9-]{0,63})(?:\s+([\s\S]*))?$/;
const STEP = /^[a-z][a-z0-9-]{0,39}$/;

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
  let resume: string | undefined;
  let rerunFrom: string | undefined;
  for (const token of rest.split(/\s+/).filter(Boolean)) {
    const named = /^([a-z][a-z0-9_]*)=(.*)$/.exec(token);
    if (named && named[1] === 'run') resume = named[2];
    else if (named && named[1] === 'from') rerunFrom = named[2];
    else if (named && declared.some((input) => input.name === named[1])) inputs[named[1]!] = named[2]!;
    else words.push(token);
  }
  if (rerunFrom !== undefined && (!resume || !RUN_ID.test(resume) || !STEP.test(rerunFrom))) {
    return { kind: 'refused', name, reason: 'from= needs a run to go on with (run=<id>) and a step id', missing: [], inputs, workflow: found };
  }
  if (resume !== undefined && !RUN_ID.test(resume)) {
    return { kind: 'refused', name, reason: `"${resume.slice(0, 40)}" is not a run id`, missing: [], inputs, workflow: found };
  }
  if (words.length) {
    const first = declared.find((input) => inputs[input.name] === undefined);
    if (!first) return { kind: 'refused', name, reason: 'this workflow takes no more words; give its inputs as name=value', missing: [], inputs, workflow: found };
    inputs[first.name] = words.join(' ');
  }
  const missing = declared.filter((input) => input.required && !(inputs[input.name] ?? '').trim()).map((input) => input.name);
  if (missing.length && resume === undefined) {
    const shape = missing.map((name) => `${name}=…`).join(' ');
    return { kind: 'refused', name, reason: `needs ${shape}. Type /${name} ${shape}`, missing, inputs, workflow: found };
  }
  return { kind: 'run', workflow: found, inputs, ...(resume !== undefined ? { resume } : {}), ...(rerunFrom !== undefined ? { rerunFrom } : {}) };
}

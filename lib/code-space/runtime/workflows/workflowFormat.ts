/**
 * A saved workflow: one Markdown file with front matter and one `## <id>` heading per step.
 *
 *   ---
 *   name: review-change
 *   description: Review a change from several angles, then check each finding
 *   inputs: target, focus?
 *   ---
 *
 *   ## split
 *   - check: list
 *   Split {{input.target}} into the files to review. Reply with a JSON list of paths.
 *
 *   ## review
 *   - needs: split
 *   - each: split
 *   Review {{item}} for bugs. Give each finding a line number.
 *
 * Fields under a heading are `- key: value` lines (needs, each, mode, files, check). Everything else under the heading is the
 * instruction. A `?` after an input name makes it optional. Placeholders: {{input.name}}, {{result.step-id}} (only for a step
 * the step needs) and {{item}} (only in a step that repeats over a list). Parsing never throws: every problem is returned with
 * its line and a plain reason, so a person can fix the file.
 */

export type StepMode = 'read' | 'write';
export type StepCheck = { kind: 'text' } | { kind: 'list' } | { kind: 'review'; what: string } | { kind: 'command'; commands: string[] };

export interface WorkflowStep {
  id: string;
  /** Line of the heading. */
  line: number;
  /** Every step whose result this one waits for: its needs, plus the list it repeats over. */
  needs: string[];
  /** The step whose list result this one repeats over, once per item. */
  each?: string;
  mode: StepMode;
  /** For a write step: the files it may change. Undefined means any file, so it never runs beside another writer. */
  files?: string[];
  check: StepCheck;
  /** The instruction, with its placeholders still in place. */
  does: string;
  /** Input names this step's instruction uses. */
  inputs: string[];
  /** Step ids whose results this step's instruction uses. */
  results: string[];
  usesItem: boolean;
}

export interface WorkflowInput {
  name: string;
  required: boolean;
}

export interface Workflow {
  name: string;
  description: string;
  inputs: WorkflowInput[];
  steps: WorkflowStep[];
  /** Commands run in order on the merged result, before it goes into the project (front matter: check: command: <command>, one line each). */
  finalChecks?: string[];
}

export interface WorkflowProblem {
  line: number;
  reason: string;
}

export type ParseResult = { ok: true; workflow: Workflow } | { ok: false; errors: WorkflowProblem[] };

export const WORKFLOW_NAME = /^[a-z][a-z0-9-]{0,63}$/;
export const STEP_ID = /^[a-z][a-z0-9-]{0,39}$/;
const INPUT_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const FIELD = /^-\s+([a-z]+):\s*(.*)$/;
const HEADING = /^##\s+(.*?)\s*$/;
const PLACEHOLDER = /\{\{([^{}]*)\}\}/g;
const FRONT_KEYS = new Set(['name', 'description', 'inputs', 'check']);
const STEP_FIELDS = new Set(['needs', 'each', 'mode', 'files', 'check']);
export const MAX_WORKFLOW_STEPS = 40;
export const MAX_INSTRUCTION_CHARS = 8_000;

interface RawStep {
  id: string;
  line: number;
  fields: Map<string, { value: string; line: number }>;
  text: Array<{ line: number; text: string }>;
  fieldsOpen: boolean;
  /** More `check: command:` lines after the first: a step may run several commands, in order. */
  extraChecks: Array<{ value: string; line: number }>;
}

/** Parses and checks one workflow file. Returns every problem found, not just the first. */
export function parseWorkflow(source: string): ParseResult {
  const errors: WorkflowProblem[] = [];
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const lines = text.split('\n');
  if (lines[0] !== '---') return { ok: false, errors: [{ line: 1, reason: 'the file must start with a --- line and front matter (name, description, inputs)' }] };
  const close = lines.indexOf('---', 1);
  if (close < 0) return { ok: false, errors: [{ line: 1, reason: 'the front matter is not closed by a --- line' }] };

  let name = '';
  let description = '';
  const finalChecks: string[] = [];
  const inputs: WorkflowInput[] = [];
  lines.slice(1, close).forEach((line, index) => {
    const at = index + 2;
    if (!line.trim()) return;
    const match = /^([a-z]+):\s*(.*)$/.exec(line);
    if (!match || !FRONT_KEYS.has(match[1]!)) {
      errors.push({ line: at, reason: `unknown front matter line "${line.slice(0, 40)}" (use name, description, inputs or check)` });
      return;
    }
    const key = match[1]!;
    const value = match[2]!.trim();
    if (key === 'name') name = value;
    else if (key === 'description') description = value;
    else if (key === 'check') {
      const command = /^command:\s*(.+)$/.exec(value)?.[1]?.trim();
      if (!command) errors.push({ line: at, reason: 'check must be command: <command>, run on the merged result' });
      else finalChecks.push(command);
    }
    else {
      for (const part of value.split(',').map((item) => item.trim()).filter(Boolean)) {
        const optional = part.endsWith('?');
        const inputName = optional ? part.slice(0, -1) : part;
        if (!INPUT_NAME.test(inputName)) errors.push({ line: at, reason: `input "${part}" must be lowercase letters, digits and underscores, starting with a letter` });
        else if (inputs.some((input) => input.name === inputName)) errors.push({ line: at, reason: `input "${inputName}" is declared more than once` });
        else inputs.push({ name: inputName, required: !optional });
      }
    }
  });
  if (!WORKFLOW_NAME.test(name)) errors.push({ line: 1, reason: `name must be lowercase letters, digits and hyphens, starting with a letter (got "${name.slice(0, 40)}")` });
  if (!description) errors.push({ line: 1, reason: 'front matter needs a description' });

  const raws: RawStep[] = [];
  let current: RawStep | null = null;
  for (let index = close + 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    const at = index + 1;
    const heading = HEADING.exec(line);
    if (heading) {
      const id = heading[1]!;
      current = { id, line: at, fields: new Map(), text: [], fieldsOpen: true, extraChecks: [] };
      raws.push(current);
      continue;
    }
    if (!current) {
      if (line.trim() && !line.startsWith('# ')) errors.push({ line: at, reason: 'text before the first step (put it under a ## step heading)' });
      continue;
    }
    if (current.fieldsOpen) {
      if (!line.trim()) continue;
      const field = FIELD.exec(line);
      if (field) {
        const key = field[1]!;
        if (!STEP_FIELDS.has(key)) errors.push({ line: at, reason: `unknown field "${key}" (use needs, each, mode, files or check)` });
        else if (key === 'check' && current.fields.has('check') && /^command:/.test(field[2]!.trim()) && /^command:/.test(current.fields.get('check')!.value)) current.extraChecks.push({ value: field[2]!.trim(), line: at });
        else if (current.fields.has(key)) errors.push({ line: at, reason: `field "${key}" is given more than once in this step` });
        else current.fields.set(key, { value: field[2]!.trim(), line: at });
        continue;
      }
      current.fieldsOpen = false;
    }
    current.text.push({ line: at, text: line });
  }

  if (raws.length === 0) errors.push({ line: 1, reason: 'the workflow has no steps (add a ## step heading)' });
  if (raws.length > MAX_WORKFLOW_STEPS) errors.push({ line: raws[MAX_WORKFLOW_STEPS]!.line, reason: `a workflow may have at most ${MAX_WORKFLOW_STEPS} steps` });

  const steps: WorkflowStep[] = [];
  const seen = new Map<string, number>();
  for (const raw of raws) {
    if (!STEP_ID.test(raw.id)) errors.push({ line: raw.line, reason: `step id "${raw.id.slice(0, 40)}" must be lowercase letters, digits and hyphens, starting with a letter` });
    if (seen.has(raw.id)) errors.push({ line: raw.line, reason: `step id "${raw.id}" is used more than once` });
    seen.set(raw.id, raw.line);
    steps.push(readStep(raw, errors));
  }

  const ids = new Map(steps.map((step) => [step.id, step]));
  for (const step of steps) {
    const fields = raws.find((raw) => raw.id === step.id)?.fields;
    for (const dependency of step.needs) {
      // A list named by each is reported with each, below.
      if (dependency === step.each || ids.has(dependency)) continue;
      errors.push({ line: fields?.get('needs')?.line ?? step.line, reason: `needs "${dependency}", which is not a step in this workflow` });
    }
    if (step.each) {
      const target = ids.get(step.each);
      const fieldLine = raws.find((raw) => raw.id === step.id)?.fields.get('each')?.line ?? step.line;
      if (!target) errors.push({ line: fieldLine, reason: `each names "${step.each}", which is not a step in this workflow` });
      else if (target.check.kind !== 'list') errors.push({ line: fieldLine, reason: `each names "${step.each}", which does not return a list (give it check: list)` });
      else if (target.id === step.id) errors.push({ line: fieldLine, reason: 'a step cannot repeat over itself' });
    }
  }
  for (const step of steps) checkPlaceholders(step, ids, inputs, raws, errors);
  for (const cycle of findCycles(steps, raws)) errors.push(cycle);

  if (errors.length > 0 || !WORKFLOW_NAME.test(name) || !description || steps.length === 0) {
    return { ok: false, errors: errors.sort((a, b) => a.line - b.line) };
  }
  return { ok: true, workflow: { name, description, inputs, steps, ...(finalChecks.length ? { finalChecks } : {}) } };
}

/** Reads one step. Always returns a step, so a bad field does not make every reference to it look unknown too. */
function readStep(raw: RawStep, errors: WorkflowProblem[]): WorkflowStep {
  const field = (key: string) => raw.fields.get(key);
  const lineOf = (key: string) => field(key)?.line ?? raw.line;

  const needs: string[] = [];
  const needsField = field('needs')?.value ?? 'none';
  if (needsField !== 'none' && needsField !== '') {
    for (const id of needsField.split(',').map((part) => part.trim()).filter(Boolean)) {
      if (!STEP_ID.test(id)) {
        errors.push({ line: lineOf('needs'), reason: `needs "${id.slice(0, 40)}" is not a valid step id` });
      } else if (!needs.includes(id)) needs.push(id);
    }
  }

  const eachField = field('each')?.value ?? 'none';
  const each = eachField === 'none' || eachField === '' ? undefined : eachField;
  if (each && !STEP_ID.test(each)) {
    errors.push({ line: lineOf('each'), reason: `each "${each.slice(0, 40)}" is not a valid step id` });
  }
  if (each && !needs.includes(each)) needs.push(each);

  const modeField = field('mode')?.value ?? 'read';
  if (modeField !== 'read' && modeField !== 'write') {
    errors.push({ line: lineOf('mode'), reason: 'mode must be read or write' });
  }
  const mode: StepMode = modeField === 'write' ? 'write' : 'read';

  let files: string[] | undefined;
  if (field('files')) {
    if (mode !== 'write') {
      errors.push({ line: lineOf('files'), reason: 'files applies only to a write step (mode: write)' });
    } else {
      files = [];
      for (const file of field('files')!.value.split(',').map((part) => part.trim()).filter(Boolean)) {
        if (file.startsWith('/') || file.split('/').includes('..') || file.includes('\\')) {
          errors.push({ line: lineOf('files'), reason: `files must be relative paths inside the project: "${file}"` });
        } else files.push(file);
      }
    }
  }

  let check: StepCheck = { kind: 'text' };
  const checkField = field('check')?.value ?? 'text';
  const review = /^review:\s*(.+)$/.exec(checkField);
  const command = /^command:\s*(.+)$/.exec(checkField);
  const checkLines = [...(field('check') ? [field('check')!] : []), ...raw.extraChecks];
  if (checkField === 'text') check = { kind: 'text' };
  else if (checkField === 'list') check = { kind: 'list' };
  else if (review) check = { kind: 'review', what: review[1]!.trim() };
  else if (command && command[1]!.trim()) {
    const commands = checkLines.map((item) => /^command:\s*(.+)$/.exec(item.value)?.[1]?.trim() ?? '');
    const blank = checkLines.find((_item, index) => !commands[index]);
    if (blank) errors.push({ line: blank.line, reason: 'check: command: needs a command after it' });
    check = { kind: 'command', commands: commands.filter(Boolean) };
  }
  else {
    errors.push({ line: lineOf('check'), reason: 'check must be text, list, or review: <what to check>' });
  }

  const does = raw.text.map((item) => item.text).join('\n').trim();
  if (!does) errors.push({ line: raw.line, reason: `step "${raw.id}" has no instruction under its fields` });
  else if (does.length > MAX_INSTRUCTION_CHARS) errors.push({ line: raw.line, reason: `step "${raw.id}" is longer than ${MAX_INSTRUCTION_CHARS} characters` });
  return { id: raw.id, line: raw.line, needs, ...(each ? { each } : {}), mode, ...(files ? { files } : {}), check, does, inputs: [], results: [], usesItem: false };
}

function checkPlaceholders(step: WorkflowStep, ids: Map<string, WorkflowStep>, inputs: WorkflowInput[], raws: RawStep[], errors: WorkflowProblem[]): void {
  const raw = raws.find((item) => item.id === step.id);
  const declared = new Set(inputs.map((input) => input.name));
  const usedInputs = new Set<string>();
  const usedResults = new Set<string>();
  const seen = new Set<string>();
  for (const match of step.does.matchAll(PLACEHOLDER)) {
    const token = match[1]!.trim();
    if (seen.has(token)) continue;
    seen.add(token);
    const line = lineContaining(raw, token, step.line);
    if (token === 'item') {
      step.usesItem = true;
      if (!step.each) errors.push({ line, reason: '{{item}} is only available in a step that repeats over a list (each)' });
      continue;
    }
    const input = /^input\.(.+)$/.exec(token);
    if (input) {
      const name = input[1]!;
      if (!declared.has(name)) errors.push({ line, reason: `uses input "${name}", which the workflow does not declare in inputs` });
      else usedInputs.add(name);
      continue;
    }
    const result = /^result\.(.+)$/.exec(token);
    if (result) {
      const id = result[1]!;
      if (!ids.has(id)) errors.push({ line, reason: `uses the result of "${id}", which is not a step in this workflow` });
      else if (!step.needs.includes(id)) errors.push({ line, reason: `uses the result of "${id}" but does not list it in needs` });
      else usedResults.add(id);
      continue;
    }
    errors.push({ line, reason: `unknown placeholder {{${token.slice(0, 40)}}}` });
  }
  step.inputs = [...usedInputs];
  step.results = [...usedResults];
}

/** The line of the instruction line that holds a placeholder, so the error points at the text that needs fixing. */
function lineContaining(raw: RawStep | undefined, token: string, fallback: number): number {
  const hit = raw?.text.find((item) => item.text.includes(`{{${token}}}`) || item.text.includes(`{{ ${token} }}`));
  return hit?.line ?? fallback;
}

/** Depth-first search over needs. Each cycle is reported once, at the needs line that closes it. */
function findCycles(steps: WorkflowStep[], raws: RawStep[]): WorkflowProblem[] {
  const byId = new Map(steps.map((step) => [step.id, step]));
  const state = new Map<string, 'open' | 'done'>();
  const problems: WorkflowProblem[] = [];
  const visit = (id: string, path: string[]) => {
    state.set(id, 'open');
    const step = byId.get(id)!;
    for (const dependency of step.needs) {
      if (!byId.has(dependency)) continue;
      if (state.get(dependency) === 'open') {
        const loop = [...path.slice(path.indexOf(dependency)), id, dependency];
        const raw = raws.find((item) => item.id === id);
        const line = raw?.fields.get('needs')?.line ?? raw?.fields.get('each')?.line ?? step.line;
        problems.push({ line, reason: `steps ${loop.join(' -> ')} form a cycle` });
      } else if (!state.has(dependency)) visit(dependency, [...path, id]);
    }
    state.set(id, 'done');
  };
  for (const step of steps) if (!state.has(step.id)) visit(step.id, []);
  return problems;
}

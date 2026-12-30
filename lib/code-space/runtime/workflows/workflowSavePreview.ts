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
  /** File names the steps name, as inputs the person can rename or fix before saving. */
  inputs: FileInput[];
}

/** A file name a step names, that the saved workflow takes as an input: `{{input.name}}` stands for it in the words. */
export interface FileInput {
  name: string;
  example: string;
}

const INPUT_NAME = /^[a-z][a-z0-9_]{0,31}$/;
const MAX_FILE_INPUTS = 8;
/** Extensions that count as a file name when the name has no folder in it (so "node.js" in prose is not a file). */
const KNOWN_EXTENSIONS = new Set(['ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'json', 'md', 'mdx', 'css', 'scss', 'html', 'py', 'go', 'rs', 'java', 'kt', 'swift', 'yml', 'yaml', 'toml', 'txt', 'sql', 'sh', 'csv', 'xml', 'svg', 'pdf']);
const WEB_ADDRESS = /\bhttps?:\/\/\S+/gi;
const FILE_NAME = /(?:^|[\s`'"(,])((?:[\w.-]+\/)*[\w-][\w.-]*\.[a-z][a-z0-9]{0,7})(?=$|[\s`'"),.;:!?])/gi;

/** The file names in the words and file lists of these steps, each once, named from the file without its extension. */
export function fileInputsFor(steps: PreviewStep[]): FileInput[] {
  const names = new Set<string>();
  const found: string[] = [];
  const texts = steps.flatMap((step) => [step.does.replace(WEB_ADDRESS, ' '), ...step.files]);
  for (const text of texts) {
    for (const match of text.matchAll(FILE_NAME)) {
      const file = match[1]!;
      const extension = file.split('.').pop()!.toLowerCase();
      if (!file.includes('/') && !KNOWN_EXTENSIONS.has(extension)) continue;
      if (!found.includes(file)) found.push(file);
    }
  }
  const inputs: FileInput[] = [];
  for (const file of found.slice(0, MAX_FILE_INPUTS)) {
    const base = (file.split('/').pop() ?? file).replace(/\.[^.]+$/, '');
    const stem = base.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28);
    let name = /^[a-z]/.test(stem) ? stem : `file_${stem}`.replace(/_+$/, '');
    for (let n = 2; names.has(name); n += 1) name = `${stem}_${n}`;
    names.add(name);
    inputs.push({ name, example: file });
  }
  return inputs;
}

/**
 * The steps with each named file written as its input: `{{input.name}}` in the words, and the file taken out of the step's
 * file list, since the list is fixed while an input is not. A step that does not name a file is unchanged.
 */
export function applyFileInputs(steps: PreviewStep[], inputs: FileInput[]): PreviewStep[] {
  const ordered = [...inputs].filter((input) => input.example.trim()).sort((a, b) => b.example.length - a.example.length);
  return steps.map((step) => {
    let does = step.does;
    for (const input of ordered) does = does.split(input.example).join(`{{input.${input.name}}}`);
    const files = step.files.filter((file) => !ordered.some((input) => input.example === file || input.example.split('/').pop() === file));
    return { ...step, does, files };
  });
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
  return { suggestedName: defaultNameForRun(runId), steps, inputs: fileInputsFor(steps) };
}

/**
 * The workflow file for the steps as the person arranged them. Each step waits for the one before it in the order given.
 * Problems (a bad name, a repeated step name, an empty step) come back instead of a file that would be refused later.
 */
export function workflowTextFromPreview(input: { name: string; description: string; steps: PreviewStep[]; inputs?: FileInput[] }): { text: string; problems: string[] } {
  const problems: string[] = [];
  if (!WORKFLOW_NAME.test(input.name)) problems.push(`the name "${input.name.slice(0, 40)}" must be lowercase letters, digits and hyphens`);
  if (!input.steps.length) problems.push('there is no step to save');
  const inputs = (input.inputs ?? []).filter((item) => item.example.trim() || item.name.trim());
  const inputNames = new Set<string>();
  for (const item of inputs) {
    if (!INPUT_NAME.test(item.name)) problems.push(`input "${item.name.slice(0, 40)}" must be lowercase letters, digits and underscores, starting with a letter`);
    if (inputNames.has(item.name)) problems.push(`input "${item.name}" is used twice`);
    inputNames.add(item.name);
  }
  const steps = applyFileInputs(input.steps, inputs);
  const seen = new Set<string>();
  for (const step of input.steps) {
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(step.id)) problems.push(`the step name "${step.id.slice(0, 40)}" must start with a letter and use lowercase letters, digits and hyphens`);
    if (seen.has(step.id)) problems.push(`the step name "${step.id}" is used twice`);
    seen.add(step.id);
    if (!step.does.trim()) problems.push(`the step "${step.id}" has no words to follow`);
    if (step.does.split('\n').some((line) => /^(#|- |---)/.test(line.trim()))) problems.push(`the words of step "${step.id}" start a heading or a setting line; take those lines out`);
    for (const file of step.files) if (/[,\r\n]/.test(file) || file !== file.trim()) problems.push(`the file "${file.slice(0, 60).replace(/\s+/g, ' ')}" in step "${step.id}" must be one name, with no comma or line break`);
  }
  const lines = ['---', `name: ${input.name}`, `description: ${input.description.replace(/\s+/g, ' ').trim()}`, ...(inputNames.size ? [`inputs: ${[...inputNames].join(', ')}`] : []), '---', ''];
  steps.forEach((step, index) => {
    lines.push(`## ${step.id}`);
    if (index > 0) lines.push(`- needs: ${steps[index - 1]!.id}`);
    if (step.mode === 'write') lines.push('- mode: write');
    if (step.files.length) lines.push(`- files: ${step.files.join(', ')}`);
    lines.push(step.does.trim(), '');
  });
  const text = `${lines.join('\n').replace(/\n+$/, '')}\n`;
  const parsed = parseWorkflow(text);
  if (!parsed.ok) problems.push(...parsed.errors.map((error) => `line ${error.line}: ${error.reason}`));
  return { text, problems };
}

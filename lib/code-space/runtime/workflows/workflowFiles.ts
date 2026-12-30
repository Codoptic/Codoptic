import { mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { scanMarkdownDir, type ProjectCommandFile } from '../customCommands';
import { parseWorkflow, WORKFLOW_NAME, type Workflow, type WorkflowProblem } from './workflowFormat';
import { BUILTIN_WORKFLOWS } from './builtinWorkflows';

/**
 * Where saved workflows live: `.codoptic/workflows/<name>.md` in a project and `~/.codoptic/workflows/<name>.md` for the
 * person. Same folders, same checks and same trust rule as custom commands: a project's workflows apply only in a trusted
 * workspace, and they are part of its trust unit (see instructionLoader.ts).
 */

export const PROJECT_WORKFLOW_DIR = '.codoptic/workflows';

export function userWorkflowsRoot(): string {
  return process.env.CODOPTIC_WORKFLOWS_DIR?.trim() || path.join(os.homedir(), '.codoptic', 'workflows');
}

export interface WorkflowFile {
  /** The command name: the file's name, which must match the name in its front matter. */
  name: string;
  origin: 'project' | 'user' | 'builtin';
  description: string;
  path: string;
  workflow: Workflow;
  text: string;
}

export function describeProblems(errors: WorkflowProblem[]): string {
  return errors.map((error) => `line ${error.line}: ${error.reason}`).join('; ');
}

function parseForScan(text: string): { ok: true; description: string } | { ok: false; reason: string } {
  const parsed = parseWorkflow(text);
  return parsed.ok ? { ok: true, description: parsed.workflow.description } : { ok: false, reason: describeProblems(parsed.errors) };
}

export async function scanProjectWorkflows(projectRoot: string): Promise<{ files: ProjectCommandFile[]; findings: string[] }> {
  const findings: string[] = [];
  const files = await scanMarkdownDir(path.join(projectRoot, PROJECT_WORKFLOW_DIR), PROJECT_WORKFLOW_DIR, findings, 'workflow', parseForScan);
  return { files, findings };
}

/** The slash-menu entries for the workflows, and for /workflows itself. A name a command already uses is left to the command. */
export function workflowListings(workflows: WorkflowFile[], taken: Set<string>): Array<{ name: string; description: string; argumentHint?: string; origin: 'workflow' }> {
  const items = workflows
    .filter((item) => !taken.has(item.name))
    .map((item) => {
      const hint = item.workflow.inputs.map((input) => input.name).join(' ');
      return { name: item.name, description: item.description, ...(hint ? { argumentHint: hint } : {}), origin: 'workflow' as const };
    });
  if (!taken.has('workflows')) items.push({ name: 'workflows', description: 'See your saved workflows and their runs', origin: 'workflow' as const });
  return items;
}

export interface WorkflowOptions {
  projectRoot: string;
  projectTrusted: boolean;
  userRoot: string;
}

/** The workflows the person may run. An untrusted workspace contributes none; a project workflow shadows a user one. */
export async function resolveWorkflows(options: WorkflowOptions): Promise<{ workflows: WorkflowFile[]; findings: string[] }> {
  const findings: string[] = [];
  const project = options.projectTrusted ? await scanProjectWorkflows(options.projectRoot) : { files: [], findings: [] };
  findings.push(...project.findings);
  const user = await scanMarkdownDir(options.userRoot, '~/.codoptic/workflows', findings, 'workflow', parseForScan);
  const workflows: WorkflowFile[] = [];
  const taken = new Set<string>();
  // A file that failed to read or parse keeps its name: a built-in of the same name must not run in its place.
  for (const finding of findings) {
    const broken = /^(?:\.codoptic\/workflows|~\/\.codoptic\/workflows)\/([a-z][a-z0-9-]{0,63})\.md: /.exec(finding);
    if (broken) taken.add(broken[1]!);
  }

  const add = (file: ProjectCommandFile, origin: 'project' | 'user' | 'builtin') => {
    const parsed = parseWorkflow(file.content);
    if (!parsed.ok) {
      findings.push(`${file.path}: ${describeProblems(parsed.errors)}`);
      // The name stays taken: a broken file does not hand its name to the built-in one, which would run in its place.
      taken.add(file.name);
      return;
    }
    if (parsed.workflow.name !== file.name) {
      findings.push(`${file.path}: line 1: the name in the front matter is "${parsed.workflow.name}", but the file is named "${file.name}"`);
      taken.add(file.name);
      return;
    }
    workflows.push({ name: file.name, origin, description: parsed.workflow.description, path: file.path, workflow: parsed.workflow, text: file.content });
    taken.add(file.name);
  };

  for (const file of project.files) add(file, 'project');
  for (const file of user) {
    if (taken.has(file.name)) {
      findings.push(`${file.name}: user workflow is shadowed by the project workflow of the same name`);
      continue;
    }
    add(file, 'user');
  }
  // The built-in ones come last: a file of the same name in the project or the person's folder wins, silently.
  for (const [name, text] of Object.entries(BUILTIN_WORKFLOWS)) {
    if (taken.has(name)) continue;
    const parsed = parseWorkflow(text);
    if (!parsed.ok) {
      findings.push(`built-in workflow ${name}: ${describeProblems(parsed.errors)}`);
      continue;
    }
    workflows.push({ name, origin: 'builtin', description: parsed.workflow.description, path: `built-in/${name}.md`, workflow: parsed.workflow, text });
  }
  return { workflows, findings };
}

/**
 * Writes a workflow into the project's folder. The name must match the front matter, and an existing file is never
 * overwritten. Saving changes the trust unit, so the person is asked to trust the project again, as for any instruction file.
 */
export async function saveWorkflowFile(projectRoot: string, name: string, text: string): Promise<{ ok: true; path: string } | { ok: false; reason: string }> {
  if (!WORKFLOW_NAME.test(name)) return { ok: false, reason: `the name "${name.slice(0, 40)}" must be lowercase letters, digits and hyphens` };
  const parsed = parseWorkflow(text);
  if (!parsed.ok) return { ok: false, reason: describeProblems(parsed.errors) };
  if (parsed.workflow.name !== name) return { ok: false, reason: `the front matter names "${parsed.workflow.name}", not "${name}"` };
  const dir = path.join(projectRoot, PROJECT_WORKFLOW_DIR);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, `${name}.md`);
  try {
    await writeFile(file, text, { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { ok: false, reason: `a workflow named ${name} already exists; choose another name` };
    throw error;
  }
  return { ok: true, path: file };
}

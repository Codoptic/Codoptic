import { agentMessageText } from './displaySanitizer';
import { failedTestNames, MANUAL_REVIEW_COMMAND, ranNoTests, SYNTAX_CHECK_COMMAND } from '@/lib/code-space/runtime/checkCommands';
import { PLAN_ARTIFACT_SECTION_TITLES } from './planTemplate';

export interface RunValidationCommand {
  command: string;
  reason: string;
}

export interface RunValidationResult {
  command: string;
  status: 'passed' | 'failed' | 'skipped';
  output: string;
  /** Test files that failed once in this run and then passed. */
  unsteady?: string[];
}

export interface PlanResponseInput {
  planPath: string;
  projectName: string;
  planContent?: string;
  inspectedFiles: Array<{ path: string; summary?: string }>;
  validationCommands: RunValidationCommand[];
}

export interface CodeResponseInput {
  projectName: string;
  files: Array<{ path: string; explanation: string }>;
  validationRuns: RunValidationResult[];
  /** Validation commands the agent ran itself that passed (audit GM-2). */
  agentChecks?: string[];
  summary?: string;
  checkpointRef?: string;
}

/** What the plan does, in its own words, and how it will be checked. The file itself is one click away on the plan card. */
export function buildPlanCompletionResponse(input: PlanResponseInput): string {
  const summary = extractSectionLead(input.planContent ?? '', 'Summary');
  const files = input.inspectedFiles.slice(0, 3).map((file) => `\`${file.path}\``);
  const checks = summarizeValidationCommands(input.validationCommands, 2);
  return [
    summary ? sentence(summary) : files.length ? `The plan is ready. It is based on ${formatList(files)}.` : 'The plan is ready.',
    checks.length ? `It will be checked with ${formatList(checks)}.` : '',
  ].filter(Boolean).join('\n\n');
}

const sentence = (text: string): string => (/[.!?:]$/.test(text) ? text : `${text}.`);

export function buildCodeCompletionResponse(input: CodeResponseInput): string {
  const lines: string[] = [];
  let lead = '';
  const cleanSummary = input.files.length ? normalizeSummary(input.summary, true) : normalizeSummary(input.summary, false);
  if (cleanSummary) lead = cleanSummary;

  // The chat already shows each edit and the changed-files list; repeat the files only when the model
  // gave no summary of its own.
  if (input.files.length && !cleanSummary) {
    const fileList = input.files.slice(0, 3).map((file) => `\`${file.path}\``);
    const suffix = input.files.length > fileList.length ? `, and ${input.files.length - fileList.length} more` : '';
    lines.push(
      `Updated ${input.files.length} file${input.files.length === 1 ? '' : 's'} in ${input.projectName}: ${formatList(fileList)}${suffix}.`,
    );
  } else if (!input.files.length) {
    lines.push(
      `No code changes were applied in ${input.projectName}. The agent could not complete the task autonomously — see the summary above for what it found and why it stopped.`,
    );
  }

  const failed = input.validationRuns.filter((run) => run.status === 'failed');
  const passed = input.validationRuns.filter((run) => run.status === 'passed');
  const skipped = input.validationRuns.filter((run) => run.status === 'skipped');
  if (failed.length) {
    // Name the tests that fail, so the person need not open the run to find out which (live probe P40). A name the model's own summary
    // already gives is not repeated.
    const label = (run: RunValidationResult): string => {
      const names = failedTestNames(run.output).filter((name) => !(cleanSummary ?? '').includes(name));
      return `\`${run.command}\`${names.length ? ` (failing: ${names.join('; ')})` : ''}`;
    };
    lines.push(`Validation still needs attention: ${failed.map(label).join(', ')}.`);
  } else if (passed.length || skipped.length || input.agentChecks?.length) {
    // Say what ran and what did not, in the command names (audit GM-2). A syntax check is not a test or build.
    // A test command that exited 0 but ran no tests checked nothing (live probe P07): it is said to be not checked, not passed.
    const emptyRuns = passed.filter((run) => ranNoTests(run.output));
    const ranCommands = [...new Set([...(input.agentChecks ?? []), ...passed.filter((run) => !emptyRuns.includes(run)).map((run) => run.command)].map((command) => command.trim()))];
    if (ranCommands.length && ranCommands.every((command) => command === SYNTAX_CHECK_COMMAND)) {
      lines.push('Checked: only a syntax check of the changed files passed. No test or build ran.');
    } else if (ranCommands.length) {
      lines.push(`Checked and passed: ${formatList(ranCommands.map((command) => `\`${command}\``))}.`);
    }
    const unsteady = [...new Set(passed.flatMap((run) => run.unsteady ?? []))];
    if (unsteady.length) lines.push(`Unsteady: ${formatList(unsteady.map((file) => `\`${file}\``))} failed once, then passed alone and in a second whole run.`);
    if (emptyRuns.length) lines.push(`Not checked: ${formatList(emptyRuns.map((run) => `\`${run.command}\``))} ran no tests.`);
    if (skipped.some((run) => run.command === MANUAL_REVIEW_COMMAND)) {
      lines.push('Not checked: no test, build or typecheck command was detected for this change.');
    } else if (skipped.length) {
      lines.push(`Skipped: ${formatList(skipped.map((run) => `\`${run.command}\``))}.`);
    }
  }

  // The model's message keeps its own paragraphs and lists; what the runtime adds follows it.
  const added = lines.join(' ');
  return [lead, added].filter(Boolean).join(/\n/.test(lead) ? '\n\n' : ' ');
}

function normalizeSummary(summary?: string, proposedOnly = false): string | null {
  // The whole message: it was cut to its first paragraph and 240 characters, which dropped what the person had asked for.
  const said = agentMessageText(summary);
  // Kept whatever its first word: a summary starting "Done" or naming missing evidence was dropped, and with it the
  // blocker it went on to state (keyword-gate audit #5).
  if (!said) return null;
  let normalized = said;
  if (proposedOnly) {
    normalized = normalized
      .replace(/^fixed\b/i, 'Proposed a fix for')
      .replace(/^updated\b/i, 'Proposed an update to')
      .replace(/^changed\b/i, 'Proposed changes to')
      .replace(/^implemented\b/i, 'Proposed an implementation for');
  }
  return normalized;
}

function summarizeValidationCommands(commands: RunValidationCommand[], limit: number): string[] {
  return commands.slice(0, limit).map((command) => `\`${command.command}\``);
}

function extractSectionBullets(content: string, heading: string): string[] {
  const lines = content.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => new RegExp(`^##\\s+${escapeRegExp(heading)}\\b`, 'i').test(line.trim()));
  if (startIndex < 0) return [];

  const bullets: string[] = [];
  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? '';
    if (/^##\s+/.test(line)) break;
    const bullet = line.match(/^[-*]\s+(.*)$/)?.[1] ?? line.match(/^\d+\.\s+(.*)$/)?.[1];
    if (!bullet) continue;
    const normalized = bullet.replace(/\s+/g, ' ').trim();
    if (normalized && !bullets.includes(normalized)) bullets.push(normalized);
    if (bullets.length >= 2) break;
  }
  return bullets;
}

function extractSectionLead(content: string, heading: string): string | null {
  const lines = content.split(/\r?\n/);
  const startIndex = lines.findIndex((line) => new RegExp(`^##\\s+${escapeRegExp(heading)}\\b`, 'i').test(line.trim()));
  if (startIndex < 0) return null;

  for (let index = startIndex + 1; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? '';
    if (!line) continue;
    if (/^##\s+/.test(line)) break;
    return line.replace(/^[-*]\s+/, '').replace(/^\d+\.\s+/, '').replace(/\s+/g, ' ').trim() || null;
  }

  return null;
}

function formatList(items: string[]): string {
  if (!items.length) return '';
  if (items.length === 1) return items[0] ?? '';
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

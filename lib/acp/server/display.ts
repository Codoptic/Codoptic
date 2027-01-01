/**
 * What the editor shows for a tool call and for an approval. The words come from the app's own approval card
 * (describeTarget in lib/code-space/toolApprovals.ts), so a command, a file, an edit or a site reads the same in both.
 * Everything shown is redacted by the caller; this file only shapes it.
 */
import path from 'node:path';
import { describeTarget } from '../../code-space/toolApprovals';

/** The most an approval shows. Past it the text is cut, and only "Allow once" and "Reject" are offered. */
export const APPROVAL_CHARS = 2000;
const DIFF_CHARS = 16_000;

export interface ApprovalView {
  title: string;
  text: string;
  /** True when the full text did not fit, so the run cannot be allowed for the whole run from the editor. */
  cut: boolean;
}

type Input = Record<string, unknown>;

function asInput(input: unknown): Input {
  return input && typeof input === 'object' && !Array.isArray(input) ? (input as Input) : {};
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function pathsOf(tool: string, input: Input): string[] {
  const out: string[] = [];
  if (tool === 'read_file' || typeof input.path === 'string') out.push(str(input.path));
  if (Array.isArray(input.files)) for (const file of input.files) if (file && typeof file === 'object') out.push(str((file as Input).path));
  if (Array.isArray(input.edits)) for (const edit of input.edits) if (edit && typeof edit === 'object') out.push(str((edit as Input).path));
  return [...new Set(out.filter(Boolean))];
}

/** The short title of a tool call in progress: "npm test", "src/a.ts", "search: foo". */
export function toolCallTitle(tool: string, input: unknown): string {
  const args = asInput(input);
  switch (tool) {
    case 'run_command': {
      const command = str(args.command);
      const rest = Array.isArray(args.args) ? args.args.filter((arg): arg is string => typeof arg === 'string') : [];
      return command ? [command, ...rest].join(' ') : 'run command';
    }
    case 'search_text': {
      const query = str(args.query) || str(args.pattern) || str(args.text);
      return query ? `search: ${query}` : 'search text';
    }
    case 'glob': {
      const pattern = str(args.pattern);
      return pattern ? `find: ${pattern}` : 'find files';
    }
    case 'read_file':
    case 'edit_file':
    case 'create_files': {
      const paths = pathsOf(tool, args);
      return paths.length ? paths.join(', ') : tool.replace(/_/g, ' ');
    }
    default:
      return tool.replace(/_/g, ' ');
  }
}

/** The file paths a tool call works on, as absolute paths, so the editor can open them. */
export function toolLocations(tool: string, input: unknown, cwd: string): Array<{ path: string }> {
  return pathsOf(tool, asInput(input)).map((file) => ({ path: path.resolve(cwd, file) }));
}

/** Diffs for an edit or a new file, when the call says what changes. Shown to the editor, never applied by it. */
export function toolDiffs(tool: string, input: unknown, cwd: string, redact: (value: string) => string): Array<Record<string, unknown>> {
  const args = asInput(input);
  const clip = (value: string) => redact(value.length > DIFF_CHARS ? `${value.slice(0, DIFF_CHARS)}\n…` : value);
  if (tool === 'edit_file' && Array.isArray(args.edits)) {
    return args.edits
      .filter((edit): edit is Input => Boolean(edit) && typeof edit === 'object')
      .map((edit) => ({ type: 'diff', path: path.resolve(cwd, str(edit.path)), oldText: clip(str(edit.search)), newText: clip(str(edit.replace)) }));
  }
  if (tool === 'create_files' && Array.isArray(args.files)) {
    return args.files
      .filter((file): file is Input => Boolean(file) && typeof file === 'object')
      .map((file) => ({ type: 'diff', path: path.resolve(cwd, str(file.path)), oldText: null, newText: clip(str(file.content)) }));
  }
  return [];
}

/** The title and the text of an approval: what will run, the folder when it is not the project's, and the app's reason. */
export function approvalView(args: { tool: string; input: unknown; cwd?: string; projectRoot: string; reason?: string; redact: (value: string) => string }): ApprovalView {
  const input = asInput(args.input);
  const described = describeTarget(args.tool, input);
  const target = described.target || args.tool.replace(/_/g, ' ');
  const verb: Record<string, string> = { run_command: 'Run command', edit_file: 'Edit', create_files: 'Create files', read_file: 'Read', search_text: 'Search', glob: 'Find files' };
  const title = args.redact(`${verb[args.tool] ?? args.tool.replace(/_/g, ' ')}: ${target}`).slice(0, 300);
  const lines: string[] = [];
  if (args.reason) lines.push(args.reason);
  if (args.cwd && path.resolve(args.cwd) !== path.resolve(args.projectRoot)) lines.push(`In folder: ${args.cwd}`);
  lines.push(target);
  for (const detail of described.details) lines.push(`${detail.label}:\n${detail.text}`);
  const full = args.redact(lines.join('\n\n'));
  if (full.length <= APPROVAL_CHARS) return { title, text: full, cut: false };
  const hidden = full.length - APPROVAL_CHARS;
  return {
    title,
    text: `${full.slice(0, APPROVAL_CHARS)}\n\n…cut: ${hidden} more characters. Open Codoptic to see all of it. Only "Allow once" and "Reject" are offered here.`,
    cut: true,
  };
}

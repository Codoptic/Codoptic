import { compile } from '../dsl/compiler';
import { convertMermaid, MermaidImportError, type MermaidIssue } from './mermaid';
import { describeSchemaError, PROJECT_FORMAT, projectFileSchema, type ProjectFileData } from '../state/projectSchema';

/** Largest file the editor will open, in bytes. */
export const MAX_OPEN_FILE_BYTES = 2 * 1024 * 1024;

/** A problem the user should see about the opened file. Lines are 1-based in the file; 0 means the whole file. */
export interface OpenNotice {
  line: number;
  kind: 'unsupported' | 'approximated' | 'error' | 'warning';
  message: string;
}

export class OpenFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpenFileError';
  }
}

export type OpenedDiagram =
  | { kind: 'project'; project: ProjectFileData; notices: OpenNotice[] }
  | { kind: 'dsl'; dsl: string; notices: OpenNotice[] }
  | { kind: 'mermaid'; dsl: string; diagramKind: 'flowchart' | 'sequence'; notices: OpenNotice[] };

// The whole header, so a diagram whose first node is called `graph` or `flowchart` still opens as this language.
const MERMAID_HEADER = /^(?:(?:flowchart|graph)(?:\s+(?:TB|TD|BT|RL|LR))?\s*(?:;.*)?|sequenceDiagram\b.*)$/;
const MERMAID_FENCE = /```mermaid[^\n]*\n([\s\S]*?)```/g;
// Other Mermaid diagram types. They are not imported, but a file of one is still read as Mermaid, so the person gets the reason
// rather than a list of DSL errors.
const MERMAID_OTHER_HEADER = /^(?:pie|classDiagram|stateDiagram(?:-v2)?|erDiagram|gantt|journey|gitGraph|mindmap|timeline|quadrantChart|requirementDiagram|C4\w*|sankey-beta|xychart-beta|block-beta|packet-beta|kanban|architecture-beta)(?=$|[\s;:])/;

function fromMermaidIssues(issues: MermaidIssue[], lineOffset: number): OpenNotice[] {
  return issues.map((issue) => ({
    line: issue.line === 0 ? 0 : issue.line + lineOffset,
    kind: issue.kind,
    message: issue.message,
  }));
}

/** Compiler errors for DSL text. Warnings are kept as notices; errors are reported too. */
function dslNotices(dsl: string): OpenNotice[] {
  return compile(dsl).diagnostics.map((d) => ({
    line: d.line,
    kind: d.severity === 'error' ? 'error' : 'warning',
    message: d.message,
  }));
}

function openProjectJson(text: string): OpenedDiagram {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'unknown error';
    throw new OpenFileError(`This file is not valid JSON (${reason}).`);
  }
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw) && 'format' in raw && raw.format !== PROJECT_FORMAT) {
    throw new OpenFileError(`This JSON file has the format "${String(raw.format)}". Codoptic opens "${PROJECT_FORMAT}" files.`);
  }
  const parsed = projectFileSchema.safeParse(raw);
  if (!parsed.success) throw new OpenFileError(describeSchemaError(parsed.error));
  return { kind: 'project', project: parsed.data, notices: [] };
}

function openMermaidText(text: string, lineOffset: number): OpenedDiagram {
  let result;
  try {
    result = convertMermaid(text);
  } catch (err) {
    if (err instanceof MermaidImportError) throw new OpenFileError(err.message);
    throw err;
  }
  const notices = fromMermaidIssues(result.issues, lineOffset);
  // The converted text must pass the app's own compiler. If it does not, that is a converter bug, so the file is not opened.
  const errors = dslNotices(result.dsl).filter((n) => n.kind === 'error');
  if (errors.length > 0) {
    const first = errors[0]!;
    throw new OpenFileError(`The Mermaid diagram could not be converted cleanly (line ${first.line}: ${first.message}).`);
  }
  return { kind: 'mermaid', dsl: result.dsl, diagramKind: result.diagramKind, notices };
}

/**
 * Works out what a file holds (Codoptic project JSON, Mermaid, or plain DSL) and returns it in a usable form.
 * Throws OpenFileError with a message for the user when the file cannot be opened.
 */
export function openDiagramText(text: string, fileName: string): OpenedDiagram {
  const normalised = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if (normalised.trim() === '') throw new OpenFileError('The file is empty.');
  if (new TextEncoder().encode(normalised).length > MAX_OPEN_FILE_BYTES) {
    throw new OpenFileError('The file is larger than 2 MB. Split the diagram into smaller layers.');
  }
  const lower = fileName.toLowerCase();
  const trimmed = normalised.trimStart();

  if (lower.endsWith('.json') || trimmed.startsWith('{')) return openProjectJson(normalised);

  if (lower.endsWith('.md') || lower.endsWith('.markdown') || /```mermaid/i.test(normalised)) {
    const blocks = [...normalised.matchAll(MERMAID_FENCE)];
    if (blocks.length === 0) throw new OpenFileError('No Mermaid block was found in this Markdown file.');
    const first = blocks[0]!;
    const fenceLine = normalised.slice(0, first.index).split('\n').length;
    const opened = openMermaidText(first[1] ?? '', fenceLine);
    if (blocks.length > 1) {
      opened.notices.push({
        line: fenceLine,
        kind: 'unsupported',
        message: `Only the first of ${blocks.length} Mermaid blocks was opened; the others were left out.`,
      });
    }
    return opened;
  }

  const firstLine = normalised.split('\n').find((l) => l.trim() !== '') ?? '';
  if (lower.endsWith('.mmd') || lower.endsWith('.mermaid') || MERMAID_HEADER.test(firstLine.trim()) || MERMAID_OTHER_HEADER.test(firstLine.trim())) {
    return openMermaidText(normalised, 0);
  }

  return { kind: 'dsl', dsl: normalised, notices: dslNotices(normalised) };
}

/** Name for a project opened from a file: "shop.diagram.json" becomes "shop". */
export function nameFromFile(fileName: string): string {
  const base = fileName.replace(/\.(diagram\.json|json|mmd|mermaid|md|markdown|txt|dsl)$/i, '').trim();
  return base || 'Imported diagram';
}

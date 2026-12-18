/**
 * Type errors an edit introduced, found in process with the project's own tsconfig.
 *
 * Claude Code takes a diagnostics baseline before an edit and then reports only the diagnostics
 * that are new (`<new-diagnostics>`, deduplicated), and Cline does the same: pre-existing errors
 * are noise the model cannot act on, and a file full of them would bury the one it just caused.
 * Both read an IDE language server; here the TypeScript language service plays that part. The
 * file is checked twice, once with its content from before the edit and once with the content
 * after, and the difference is reported. Only the edited file is checked, so an error that surfaces
 * in a different file (a changed signature, say) is left to the model's own typecheck run, which
 * the completion gate already requires.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

export interface TypeIssue {
  line: number;
  code: number;
  message: string;
}

interface ProjectService {
  service: ts.LanguageService;
  overrides: Map<string, { version: number; content: string }>;
  disabled: boolean;
}

const TYPED_EXTENSION = /\.(?:ts|tsx|mts|cts)$/i;
/** A single check slower than this turns diagnostics off for the project for the rest of the process. */
const SLOW_CHECK_MS = 20_000;
const MAX_ISSUES = 5;

const projects = new Map<string, ProjectService | null>();
let counter = 0;

export function typeDiagnosticsEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.CODE_SPACE_TYPE_DIAGNOSTICS !== '0';
}

function loadProject(root: string): ProjectService | null {
  const cached = projects.get(root);
  if (cached !== undefined) return cached;
  const configPath = path.join(root, 'tsconfig.json');
  if (!existsSync(configPath)) {
    projects.set(root, null);
    return null;
  }
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) {
    projects.set(root, null);
    return null;
  }
  const parsed = ts.parseJsonConfigFileContent(read.config, ts.sys, root, { noEmit: true });
  const overrides = new Map<string, { version: number; content: string }>();
  const host: ts.LanguageServiceHost = {
    getScriptFileNames: () => Array.from(new Set([...parsed.fileNames, ...overrides.keys()])),
    getScriptVersion: (file) => {
      const override = overrides.get(file);
      if (override) return `o${override.version}`;
      try {
        return `d${statSync(file).mtimeMs}`;
      } catch {
        return '0';
      }
    },
    getScriptSnapshot: (file) => {
      const override = overrides.get(file);
      if (override) return ts.ScriptSnapshot.fromString(override.content);
      if (!ts.sys.fileExists(file)) return undefined;
      return ts.ScriptSnapshot.fromString(readFileSync(file, 'utf8'));
    },
    getCurrentDirectory: () => root,
    getCompilationSettings: () => ({ ...parsed.options, noEmit: true }),
    getDefaultLibFileName: (options) => ts.getDefaultLibFilePath(options),
    fileExists: ts.sys.fileExists,
    readFile: ts.sys.readFile,
    readDirectory: ts.sys.readDirectory,
    directoryExists: ts.sys.directoryExists,
    getDirectories: ts.sys.getDirectories,
  };
  const project: ProjectService = { service: ts.createLanguageService(host, ts.createDocumentRegistry()), overrides, disabled: false };
  projects.set(root, project);
  return project;
}

function diagnosticsFor(project: ProjectService, file: string, content: string): ts.Diagnostic[] {
  project.overrides.set(file, { version: (counter += 1), content });
  try {
    return [...project.service.getSyntacticDiagnostics(file), ...project.service.getSemanticDiagnostics(file)].filter((d) => d.category === ts.DiagnosticCategory.Error);
  } finally {
    project.overrides.delete(file);
  }
}

const keyOf = (d: ts.Diagnostic) => `${d.code}:${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;

/**
 * Errors in `relativePath` that exist in `after` and not in `before`. Matching is by code and
 * message with multiplicity, never by line, because an edit shifts every line below it.
 * Returns [] when the project has no tsconfig, the file is not TypeScript, or checking is off.
 */
export function newTypeErrors(root: string, relativePath: string, before: string | undefined, after: string): TypeIssue[] {
  if (!typeDiagnosticsEnabled() || !TYPED_EXTENSION.test(relativePath)) return [];
  try {
    const project = loadProject(root);
    if (!project || project.disabled) return [];
    const file = path.resolve(root, relativePath);
    const started = Date.now();
    const baseline = before === undefined ? [] : diagnosticsFor(project, file, before);
    const current = diagnosticsFor(project, file, after);
    if (Date.now() - started > SLOW_CHECK_MS) project.disabled = true;
    const remaining = new Map<string, number>();
    for (const d of baseline) remaining.set(keyOf(d), (remaining.get(keyOf(d)) ?? 0) + 1);
    const fresh: TypeIssue[] = [];
    for (const d of current) {
      const key = keyOf(d);
      const left = remaining.get(key) ?? 0;
      if (left > 0) {
        remaining.set(key, left - 1);
        continue;
      }
      const position = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start).line + 1 : 0;
      fresh.push({ line: position, code: d.code, message: ts.flattenDiagnosticMessageText(d.messageText, ' ') });
      if (fresh.length >= MAX_ISSUES) break;
    }
    return fresh;
  } catch {
    return [];
  }
}

export function formatTypeIssues(file: string, issues: TypeIssue[]): string {
  if (!issues.length) return '';
  return [
    `New type errors this edit introduced in ${file} (the edit is applied; fix them, or ignore them only if a later edit in your plan resolves them):`,
    ...issues.map((issue) => `- ${file}:${issue.line} TS${issue.code} ${issue.message}`),
  ].join('\n');
}

/** Test hook: forget cached language services. */
export function resetTypeDiagnostics(): void {
  projects.clear();
}

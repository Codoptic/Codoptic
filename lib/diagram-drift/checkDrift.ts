/**
 * Compares a saved diagram with the code it was drawn from. Deterministic: no model call. For each node with a `source`
 * it reports one of: the file is gone, the file moved (git rename, then similar content, then a unique file name), or the
 * named line no longer holds the node's name. It also lists code files in the diagram's folders that no node covers.
 * Paths are checked against the project root with the same containment and secret rules the rest of the app uses.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { compile } from '@/lib/dsl/compiler';
import { formatSourceRef, parseSourceRef } from '@/lib/dsl/sourceRef';
import {
  MAX_TEXT_FILE_BYTES,
  isPathInside,
  isSecretFilePath,
  listAllProjectFilesFresh,
  normalizeContextPath,
  resolveWorkspacePath,
} from '@/lib/code-space/runtime/repoMap';
import { lineFingerprint, type DrawnLines } from './drawnLines';
import { gitContext, isCommitId, renamesSince, runGitText } from './git';

export interface DriftSource {
  nodeName: string;
  /** The `source` value as the diagram has it now. */
  source: string;
  path: string;
  line: number | null;
}

export interface DriftReport {
  /** The commit the diagram was drawn from, when it was a valid commit id. */
  recordedCommit: string | null;
  /** HEAD now, or null when the folder is not a git work tree. */
  currentCommit: string | null;
  isGit: boolean;
  /** Nodes that carry a source. */
  checked: number;
  /** Nodes whose source still matches the code. */
  unchanged: number;
  invalid: Array<DriftSource & { reason: string }>;
  missing: DriftSource[];
  moved: Array<DriftSource & { to: string; via: 'git' | 'content' | 'name' }>;
  lines: Array<DriftSource & { symbol: string; suggestedLine: number | null }>;
  newModules: Array<{ path: string; folder: string }>;
  /** Text for the diagram agent when there are new modules to cover; null otherwise. Never sent automatically. */
  preparedRequest: string | null;
  /** The edits a one-click update makes, in node order. */
  updates: DriftUpdate[];
}

export type DriftUpdate =
  | { nodeName: string; kind: 'set-source'; source: string }
  | { nodeName: string; kind: 'mark-removed'; was: string };

export interface CheckDriftInput {
  root: string;
  dsl: string;
  /** The commit recorded when the diagram was generated. */
  commit?: string | null;
  /** Fingerprints of the source lines when it was generated; they win over the commit, which misses uncommitted work. */
  lines?: DrawnLines | null;
}

const CODE_EXTENSIONS = /\.(?:[cm]?[jt]sx?|py|go|rs|java|rb|php|cs|kt|swift|vue|svelte|scala|c|cc|cpp|h|hpp)$/i;
const TEST_FILE = /(^|\/)(__tests__|tests?|spec)\/|\.(test|spec)\.[^/]+$/i;
const MAX_NEW_MODULES = 50;
/** Lines whose text is at least this similar (Jaccard, over distinct trimmed lines) count as the same file moved. */
const CONTENT_SIMILARITY = 0.5;

/** Whether a line of code holds the node's name: the name written together, or every word of it of three letters or more. */
export function lineHoldsSymbol(text: string, name: string): boolean {
  const lower = text.toLowerCase();
  const compact = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (compact.length >= 3 && lower.includes(compact)) return true;
  const words = name.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word.length >= 3);
  if (words.length === 0) return true; // Too short to check: never report it.
  return words.every((word) => lower.includes(word));
}

/** The line nearest `wanted` (1-based) that holds the name. A compact match is preferred over a loose one. */
function nearestHoldingLine(lines: string[], name: string, wanted: number): number | null {
  const compact = name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const strict: number[] = [];
  const loose: number[] = [];
  lines.forEach((text, index) => {
    if (compact.length >= 3 && text.toLowerCase().includes(compact)) strict.push(index + 1);
    else if (lineHoldsSymbol(text, name) && name.trim()) loose.push(index + 1);
  });
  const pick = (list: number[]) => list.reduce<number | null>((best, line) => (best === null || Math.abs(line - wanted) < Math.abs(best - wanted) ? line : best), null);
  if (strict.length) return pick(strict);
  return loose.length === 1 ? loose[0]! : null;
}

/** Where the line the box pointed at is now, when it only moved: the same text, nearest to where it was. */
function nearestSameLine(lines: string[], drawn: string | null, wanted: number): number | null {
  // A bracket or a blank says nothing about which line it was.
  if (!drawn || drawn.replace(/[^\p{L}\p{N}]+/gu, '').length < 6) return null;
  let best: number | null = null;
  lines.forEach((text, index) => {
    if (text.trim() === drawn && (best === null || Math.abs(index + 1 - wanted) < Math.abs(best - wanted))) best = index + 1;
  });
  return best;
}

/** The same, when only the line's fingerprint is known. */
function nearestSameFingerprint(lines: string[], fingerprint: string | undefined, wanted: number): number | null {
  if (!fingerprint) return null;
  let best: number | null = null;
  lines.forEach((text, index) => {
    if (best !== null && Math.abs(index + 1 - wanted) >= Math.abs(best - wanted)) return;
    if (text.trim().length >= 6 && lineFingerprint(text) === fingerprint) best = index + 1;
  });
  return best;
}

function distinctLines(text: string): Set<string> {
  return new Set(text.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length > 0));
}

function similarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let shared = 0;
  for (const line of a) if (b.has(line)) shared += 1;
  return shared / (a.size + b.size - shared);
}

/** Why a source path must not be read, or null when it may be. Relative paths only, inside the project, not a secret. */
function refusal(root: string, relative: string): string | null {
  if (!relative) return 'The source names no file.';
  if (path.isAbsolute(relative) || relative.startsWith('~')) return 'The source must be a path relative to the project root.';
  const normalized = normalizeContextPath(relative);
  if (normalized.split('/').includes('..')) return 'The source path goes outside the project.';
  if (!isPathInside(root, normalized)) return 'The source path goes outside the project.';
  if (isSecretFilePath(normalized)) return 'The source names a secret or credential file, which is never read.';
  return null;
}

async function readProjectText(root: string, relative: string): Promise<string | null> {
  const real = await resolveWorkspacePath(root, relative);
  if (!real) return null;
  try {
    const stat = await fs.stat(real);
    if (!stat.isFile() || stat.size > MAX_TEXT_FILE_BYTES) return null;
    return await fs.readFile(real, 'utf8');
  } catch {
    return null;
  }
}

async function exists(root: string, relative: string): Promise<boolean> {
  try {
    await fs.stat(path.join(root, relative));
    return true;
  } catch {
    return false;
  }
}

export async function checkDrift(input: CheckDriftInput): Promise<DriftReport> {
  const root = await fs.realpath(input.root);
  const diagram = compile(input.dsl);
  const sourced = diagram.nodes.filter((node) => node.source);
  const git = await gitContext(root);
  const recordedCommit = isCommitId(input.commit) ? input.commit : null;
  const renames = git.isGit && recordedCommit ? await renamesSince(root, recordedCommit, git.prefix) : new Map<string, string>();
  const files = await listAllProjectFilesFresh(root);
  const fileSet = new Set(files);

  // Files that existed at the recorded commit: a candidate for a moved file is one that did not.
  let oldTree: Set<string> | null = null;
  if (git.isGit && recordedCommit) {
    const tree = await runGitText(root, ['ls-tree', '-r', '--name-only', '-z', recordedCommit, '--']).catch(() => null);
    if (tree !== null) oldTree = new Set(tree.split('\0').filter(Boolean).filter((p) => p.startsWith(git.prefix)).map((p) => p.slice(git.prefix.length)));
  }

  const report: DriftReport = {
    recordedCommit,
    currentCommit: git.head,
    isGit: git.isGit,
    checked: sourced.length,
    unchanged: 0,
    invalid: [],
    missing: [],
    moved: [],
    lines: [],
    newModules: [],
    preparedRequest: null,
    updates: [],
  };
  const covered = new Set<string>();
  const drawnFiles = new Map<string, string[] | null>();
  const lineWhenDrawn = async (file: string, line: number): Promise<string | null> => {
    if (!oldTree?.has(file)) return null;
    if (!drawnFiles.has(file)) {
      const text = await runGitText(root, ['show', `${recordedCommit}:${git.prefix}${file}`]).catch(() => null);
      drawnFiles.set(file, text === null ? null : text.split(/\r?\n/).map((item) => item.trim()));
    }
    return drawnFiles.get(file)?.[line - 1] || null;
  };

  for (const node of sourced) {
    const original = node.source!;
    const ref = parseSourceRef(original);
    const entry: DriftSource = { nodeName: node.name, source: original, path: ref.path, line: ref.line };
    const reason = refusal(root, ref.path);
    if (reason) {
      report.invalid.push({ ...entry, reason });
      continue;
    }
    let current = normalizeContextPath(ref.path);
    let stillThere = await resolveWorkspacePath(root, current);
    if (!stillThere && (await exists(root, current))) {
      report.invalid.push({ ...entry, reason: 'The source resolves outside the project (a symbolic link).' });
      continue;
    }

    let movedTo: { to: string; via: 'git' | 'content' | 'name' } | null = null;
    if (!stillThere) {
      const renamed = renames.get(current);
      if (renamed && fileSet.has(renamed)) movedTo = { to: renamed, via: 'git' };
      if (!movedTo && oldTree && oldTree.has(current)) {
        const oldText = await runGitText(root, ['show', `${recordedCommit}:${git.prefix}${current}`]).catch(() => null);
        if (oldText !== null) {
          const oldLines = distinctLines(oldText);
          const candidates = files.filter((f) => !oldTree!.has(f) && CODE_EXTENSIONS.test(f));
          let best: { file: string; score: number } | null = null;
          let runnerUp = 0;
          for (const candidate of candidates) {
            const text = await readProjectText(root, candidate);
            if (text === null) continue;
            const score = similarity(oldLines, distinctLines(text));
            if (!best || score > best.score) {
              runnerUp = best ? best.score : 0;
              best = { file: candidate, score };
            } else if (score > runnerUp) runnerUp = score;
          }
          if (best && best.score >= CONTENT_SIMILARITY && best.score > runnerUp) movedTo = { to: best.file, via: 'content' };
        }
      }
      if (!movedTo) {
        const base = path.posix.basename(current);
        const sameName = files.filter((f) => path.posix.basename(f) === base);
        if (sameName.length === 1) movedTo = { to: sameName[0]!, via: 'name' };
        else if (sameName.length > 1) {
          const holding: string[] = [];
          for (const f of sameName) {
            const text = await readProjectText(root, f);
            if (text !== null && text.split(/\r?\n/).some((line) => lineHoldsSymbol(line, node.name))) holding.push(f);
          }
          if (holding.length === 1) movedTo = { to: holding[0]!, via: 'name' };
        }
      }
      if (!movedTo) {
        report.missing.push(entry);
        report.updates.push({ nodeName: node.name, kind: 'mark-removed', was: original });
        covered.add(current);
        continue;
      }
      report.moved.push({ ...entry, to: movedTo.to, via: movedTo.via });
      current = movedTo.to;
      stillThere = await resolveWorkspacePath(root, current);
    }
    covered.add(current);

    let finalLine = ref.line;
    let issue = movedTo !== null;
    if (ref.line !== null && stillThere) {
      const text = await readProjectText(root, current);
      if (text !== null) {
        const lines = text.split(/\r?\n/);
        const now = lines[ref.line - 1]?.trim();
        // What the line said when the diagram was drawn. A box is often named in words the code does not use, so a line
        // without the name is only drift when the line itself changed.
        const fingerprint = input.lines?.[original];
        const drawn = fingerprint ? null : await lineWhenDrawn(normalizeContextPath(ref.path), ref.line);
        const holds = now !== undefined && (now === drawn || (fingerprint !== undefined && lineFingerprint(now) === fingerprint) || lineHoldsSymbol(now, node.name));
        if (!holds) {
          const suggested = nearestSameFingerprint(lines, fingerprint, ref.line) ?? nearestSameLine(lines, drawn, ref.line) ?? nearestHoldingLine(lines, node.name, ref.line);
          report.lines.push({ ...entry, path: current, symbol: node.name, suggestedLine: suggested });
          issue = true;
          if (suggested !== null) finalLine = suggested;
        }
      }
    }

    const next = formatSourceRef({ path: current, line: finalLine });
    if (next !== original) report.updates.push({ nodeName: node.name, kind: 'set-source', source: next });
    if (!issue) report.unchanged += 1;
  }

  // New code files in the folders the diagram uses, which no node covers yet.
  const folders = new Set([...covered].map((file) => path.posix.dirname(file)));
  const candidates = files
    .filter((file) => CODE_EXTENSIONS.test(file) && !TEST_FILE.test(file) && !covered.has(file) && folders.has(path.posix.dirname(file)))
    .filter((file) => !isSecretFilePath(file))
    .sort();
  report.newModules = candidates.slice(0, MAX_NEW_MODULES).map((file) => ({ path: file, folder: path.posix.dirname(file) }));
  if (report.newModules.length) {
    const list = report.newModules.map((m) => m.path).join(', ');
    report.preparedRequest =
      `Add the new code modules that the diagram does not cover yet, each as a node with a source: ${list}. ` +
      'Keep the existing nodes and edges. Add an edge only where the code shows the dependency, and check the diagram with compile_diagram.';
  }
  return report;
}

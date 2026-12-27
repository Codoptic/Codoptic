import path from 'node:path';
import { normalizeContextPath, safeReadTextFile } from './repoMap';
import { extractLocalImportSpecifiers } from './symbolScanner';

export interface DependencyEdge {
  from: string;
  to: string;
  reason: 'direct_import' | 'reverse_importer';
}

/** The only file types whose text can hold an import this module follows. */
const CAN_IMPORT = new Set(['ts', 'tsx', 'mts', 'cts', 'js', 'jsx', 'mjs', 'cjs', 'vue', 'svelte', 'astro', 'mdx']);

/**
 * How far the search for importers goes. A person may open a folder that holds all their projects (hundreds of thousands of files):
 * reading every one of them, and keeping the text, took the whole server down.
 */
export interface ImporterLimits {
  files: number;
  bytes: number;
  ms: number;
}
const IMPORTER_LIMITS: ImporterLimits = { files: 6_000, bytes: 96 * 1024 * 1024, ms: 5_000 };
const READ_TOGETHER = 16;

/** Files that could import one of `selected`, the nearest folders first, since an importer usually sits close by. */
function importersNearestFirst(candidates: Iterable<string>, selected: Set<string>, limit: number): string[] {
  const near = new Map<string, number>();
  for (const file of selected) {
    let dir = path.posix.dirname(file);
    for (let up = 0; ; up += 1) {
      const before = near.get(dir);
      if (before === undefined || before > up) near.set(dir, up);
      if (dir === '.' || dir === '/') break;
      dir = path.posix.dirname(dir);
    }
  }
  const rings: string[][] = [];
  for (const file of candidates) {
    if (selected.has(file) || !CAN_IMPORT.has(file.slice(file.lastIndexOf('.') + 1).toLowerCase())) continue;
    let dir = path.posix.dirname(file);
    let down = 0;
    while (!near.has(dir) && dir !== '.' && dir !== '/') {
      dir = path.posix.dirname(dir);
      down += 1;
    }
    const distance = (near.get(dir) ?? 0) + down;
    const ring = (rings[distance] ??= []);
    if (ring.length < limit) ring.push(file);
  }
  return rings.flat().slice(0, limit);
}

export function resolveLocalImport(
  fromFile: string,
  specifier: string,
  candidateSet: Set<string>,
): string | null {
  const baseDir = path.posix.dirname(normalizeContextPath(fromFile));
  const raw = normalizeContextPath(path.posix.normalize(path.posix.join(baseDir, specifier)));
  const possible = [
    raw,
    `${raw}.ts`,
    `${raw}.tsx`,
    `${raw}.js`,
    `${raw}.jsx`,
    `${raw}.json`,
    `${raw}/index.ts`,
    `${raw}/index.tsx`,
    `${raw}/index.js`,
    `${raw}/index.jsx`,
  ];
  return possible.find((candidate) => candidateSet.has(candidate)) ?? null;
}

export async function traceDependencyEdges({
  root,
  candidates,
  selected,
  limits = IMPORTER_LIMITS,
}: {
  root: string;
  candidates: string[];
  selected: string[];
  limits?: ImporterLimits;
}): Promise<{ files: Set<string>; edges: DependencyEdge[]; /** Not every file that could import these was looked at. */ partial: boolean }> {
  const candidateSet = new Set(candidates.map(normalizeContextPath));
  const selectedSet = new Set(selected.map(normalizeContextPath));
  const expanded = new Set(selectedSet);
  const edges: DependencyEdge[] = [];
  const read = async (file: string) => (await safeReadTextFile(root, file)) ?? '';

  for (const file of selectedSet) {
    const content = await read(file);
    for (const specifier of extractLocalImportSpecifiers(content)) {
      const resolved = resolveLocalImport(file, specifier, candidateSet);
      if (!resolved) continue;
      expanded.add(resolved);
      edges.push({ from: file, to: resolved, reason: 'direct_import' });
    }
  }

  const selectedAfterDeps = new Set(expanded);
  const wanted = importersNearestFirst(candidateSet, expanded, limits.files + 1);
  let partial = wanted.length > limits.files;
  const queue = wanted.slice(0, limits.files);
  const stopAt = Date.now() + limits.ms;
  let bytes = 0;
  for (let at = 0; at < queue.length; at += READ_TOGETHER) {
    if (bytes > limits.bytes || Date.now() > stopAt) {
      partial = true;
      break;
    }
    const batch = queue.slice(at, at + READ_TOGETHER);
    const texts = await Promise.all(batch.map(read));
    batch.forEach((candidate, index) => {
      const content = texts[index]!;
      bytes += content.length;
      for (const specifier of extractLocalImportSpecifiers(content)) {
        const resolved = resolveLocalImport(candidate, specifier, candidateSet);
        if (!resolved || !selectedAfterDeps.has(resolved)) continue;
        expanded.add(candidate);
        edges.push({ from: candidate, to: resolved, reason: 'reverse_importer' });
        break;
      }
    });
  }

  return { files: expanded, edges, partial };
}

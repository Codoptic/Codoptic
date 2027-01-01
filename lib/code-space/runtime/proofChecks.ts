/**
 * What a run still owes before it may call itself finished, read from its changes and the project's imports, never from the
 * wording of the request or the summary. The live goal run of 25 December passed its own 112 tests and 104 of 198 hidden
 * ones: 14 of the 18 modules it wrote had no test, and it had changed a frontend file nobody asked it to touch.
 */
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { extractImportGraph } from '@/lib/agent/repo/importGraph';
import { isTestPath } from './completionEvidence';
import type { LedgerEntry } from './tools/context';
import { isNonCode } from './validationBaseline';

export interface ProofItem {
  kind: 'untested' | 'outside' | 'test_weakened';
  path: string;
  /** One line a person can read: what is open about this file. */
  text: string;
}

/** Languages whose imports the project's import graph resolves to files. */
const MODULE = /\.(?:[cm]?[jt]sx?|py)$/i;
/** Files that only configure tools, or are written by them. */
const CONFIG = /(?:^|\/)(?:[^/]*\.config\.[cm]?[jt]s|[^/]*\.d\.ts|conftest\.py|setup\.py|__init__\.py|package(?:-lock)?\.json|tsconfig[^/]*\.json|[^/]*\.(?:lock|ya?ml|toml|json|ini|cfg))$/i;
/** From this many new modules, a run that wrote no test at all is asked about them. */
const MODULES_NEEDING_TESTS = 3;

const SKIPPED_TEST = /\b(?:it|test|describe|suite)\.(?:skip|todo)\b|\b(?:xit|xtest|xdescribe)\s*\(|\bskip:\s*(?:true|['"`])|@pytest\.mark\.(?:skip|xfail)|@unittest\.skip|\bpytest\.skip\(|\bt\.Skip(?:Now|f)?\(/g;
const TEST_DECLARATION = /(?:^|[^.\w])(?:it|test)(?:\.each\([^)]*\))?\s*\(|^\s*(?:async\s+)?def\s+test_|^func\s+Test\w+\(/gm;

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

/** The files and folders of this project that the request names. */
function namedInRequest(task: string, files: readonly string[]): { files: Set<string>; folders: string[] } {
  const known = new Set(files);
  const folders = new Set(files.flatMap((file) => file.split('/').slice(0, -1).map((_, index, parts) => parts.slice(0, index + 1).join('/'))));
  const named = { files: new Set<string>(), folders: [] as string[] };
  for (const word of new Set(task.split(/[\s`'"()[\]{}<>,;:]+/))) {
    const token = word.replace(/^\.\//, '').replace(/[.!?/]+$/, '');
    if (!token) continue;
    if (known.has(token)) named.files.add(token);
    else if (folders.has(token) && /\//.test(word)) named.folders.push(token);
    else if (/\.\w+$/.test(token)) for (const file of files) if (file.endsWith(`/${token}`)) named.files.add(file);
  }
  return named;
}

/**
 * Every module path the test files name, without extensions: relative ones from the test's folder, others as written. All
 * quoted paths are read, not only import statements, because tests also load modules through URLs, joined paths and aliases.
 */
async function modulesNamedIn(root: string, tests: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  await Promise.all(tests.slice(0, 600).map(async (test) => {
    const text = await readFile(path.join(root, test), 'utf8').catch(() => '');
    if (/\.py$/.test(test)) {
      for (const match of text.matchAll(/^\s*(?:from\s+([\w.]+)\s+import\s+([^\n#]+)|import\s+([^\n#]+))/gm)) {
        const base = (match[1] ?? '').replace(/^\.+/, '').split('.').join('/');
        if (base) out.add(base);
        for (const name of (match[2] ?? match[3] ?? '').split(',')) {
          const word = name.trim().replace(/^\(/, '').split(/\s+/)[0]?.split('.').join('/');
          if (word) out.add(base ? `${base}/${word}` : word);
        }
      }
      return;
    }
    for (const [, quoted] of text.matchAll(/["'`]([^"'`\s$]+)["'`]/g)) {
      const bare = quoted!.replace(/\.[cm]?[jt]sx?$/, '');
      if (bare.startsWith('.')) out.add(path.posix.normalize(path.posix.join(path.posix.dirname(test), bare)));
      else if (bare.includes('/')) out.add(bare.replace(/^(?:[@~#]\/|\/)/, ''));
    }
    // A program is tested by running it: execSync('node bin/todo.js add milk') imports nothing and still checks it.
    if (/\bchild_process\b|\bexeca\b/.test(text)) {
      for (const [, script] of text.matchAll(/(?<![\w.-])((?:[\w.-]+\/)*[\w-][\w.-]*?)\.[cm]?[jt]sx?(?![\w.-])/g)) {
        out.add(script!.replace(/^(?:\.{1,2}\/)+/, ''));
      }
    }
  }));
  return out;
}

export async function findOpenProof(input: { root: string; task: string; ledger: ReadonlyMap<string, LedgerEntry>; files: readonly string[] }): Promise<ProofItem[]> {
  const changed = [...input.ledger].filter(([file]) => !file.startsWith('.agent/'));
  if (!changed.length) return [];
  const live = changed.filter(([, entry]) => !entry.deleted);
  const created = live.filter(([, entry]) => entry.existedBefore === false).map(([file]) => file);
  const newModules = created.filter((file) => MODULE.test(file) && !isTestPath(file) && !CONFIG.test(file) && !isNonCode(file));
  const items: ProofItem[] = [];

  const tests = [...new Set([...input.files, ...created])].filter((file) => isTestPath(file) && MODULE.test(file) && !input.ledger.get(file)?.deleted);
  const wroteTests = live.some(([file]) => isTestPath(file) && MODULE.test(file));
  if (newModules.length && (wroteTests || newModules.length >= MODULES_NEEDING_TESTS)) {
    const named = await modulesNamedIn(input.root, tests);
    for (const file of newModules) {
      const bare = file.replace(/\.\w+$/, '');
      const covered = [...named].some((name) => bare === name || bare === `${name}/index` || bare.endsWith(`/${name}`) || bare.endsWith(`/${name}/index`));
      if (!covered) items.push({ kind: 'untested', path: file, text: `${file} is new and no test file imports or runs it` });
    }
  }

  // Only a request that says where the work is can be overstepped.
  const named = namedInRequest(input.task, input.files);
  if (named.files.size || named.folders.length) {
    const inScope = (file: string) => named.files.has(file) || named.folders.some((folder) => file.startsWith(`${folder}/`));
    const edited = live.filter(([file, entry]) => entry.existedBefore !== false && entry.beforeContent !== entry.afterContent && MODULE.test(file) && !isTestPath(file) && !CONFIG.test(file)).map(([file]) => file);
    const suspects = edited.filter((file) => !inScope(file));
    if (suspects.length) {
      // A file that imports what the work is about, or is imported by it, had a reason to change.
      const near = [...new Set([...named.files, ...created, ...edited])];
      const graph = await extractImportGraph(input.root, near, { maxFiles: 600, maxBytesPerFile: 400_000 });
      const work = (file: string) => inScope(file) || created.includes(file);
      for (const file of suspects) {
        const linked = graph.edges.some((edge) => (edge.from === file && work(edge.to)) || (edge.to === file && work(edge.from)));
        if (!linked) items.push({ kind: 'outside', path: file, text: `${file} was changed, but the request does not name it and nothing it names uses it` });
      }
    }
  }

  for (const [file, entry] of changed) {
    if (!isTestPath(file)) continue;
    const before = entry.existedBefore === false ? '' : entry.beforeContent;
    if (entry.deleted) {
      if (before) items.push({ kind: 'test_weakened', path: file, text: `${file}, an existing test file, was deleted` });
      continue;
    }
    const skipped = count(entry.afterContent, SKIPPED_TEST) - count(before, SKIPPED_TEST);
    if (skipped > 0) items.push({ kind: 'test_weakened', path: file, text: `${file} now skips ${skipped} test${skipped === 1 ? '' : 's'}` });
    const lost = count(before, TEST_DECLARATION) - count(entry.afterContent, TEST_DECLARATION);
    if (lost > 0) items.push({ kind: 'test_weakened', path: file, text: `${file} has ${lost} fewer test${lost === 1 ? '' : 's'} than before` });
  }
  return items;
}

/** The reasons the model gave for leaving items open: `leftAsIs: [{ path, reason }]`. A reason with no words is not one. */
export function reasonsGiven(value: unknown): Map<string, string> {
  const out = new Map<string, string>();
  for (const item of Array.isArray(value) ? value : []) {
    const { path: file, reason } = (item ?? {}) as { path?: unknown; reason?: unknown };
    if (typeof file === 'string' && typeof reason === 'string' && reason.trim()) out.set(path.posix.normalize(file.trim()), reason.trim().slice(0, 400));
  }
  return out;
}

export function proofRequest(items: readonly ProofItem[]): string {
  const shown = items.slice(0, 40).map((item) => `- ${item.text}`);
  const more = items.length > shown.length ? `\n- and ${items.length - shown.length} more` : '';
  return [
    `Cannot complete yet. These are open:\n${shown.join('\n')}${more}`,
    'For each one, either put it right (write a test that imports the module and checks what it does; restore a file the work did not need; restore the test), or, if it is right as it is, name it in leftAsIs with the reason when you call attempt_completion again. The person sees those reasons.',
  ].join('\n');
}

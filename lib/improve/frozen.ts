/**
 * The frozen measure: copies of the files that judge a change, kept where the loop's tries cannot reach them, with their
 * hashes. The loop writes them before the first try, copies them back into every try before each measure, and checks them
 * before and after each measure. A change that edits a measure file is refused, and a frozen copy that changes stops the loop.
 *
 * Which files: the person's measure command's own files, and the one script line of package.json that the command runs
 * (package.json is never frozen whole, because a change to another script should not count as tampering).
 *
 * The honest limit: a hash check detects and refuses; it does not prevent. Prevention is the sandbox's job: it denies writes
 * under ~/.codoptic for every command the agent runs (sandboxRuntime.ts, stateDenials). A state folder moved elsewhere with
 * CODOPTIC_STATE_DIR is not covered by that rule yet: see the report.
 */
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';

export const sha256 = (text: string | Buffer): string => createHash('sha256').update(text).digest('hex');

export interface FrozenFileSpec {
  kind: 'file';
  /** Path relative to the project root, with forward slashes. */
  rel: string;
}

export interface FrozenScriptSpec {
  kind: 'script';
  rel: 'package.json';
  /** The key under "scripts", e.g. "bench". */
  key: string;
}

export type FrozenSpec = FrozenFileSpec | FrozenScriptSpec;

export interface FrozenEntry {
  spec: FrozenSpec;
  sha256: string;
}

export interface FrozenManifest {
  /** Absolute folder holding the copies. Mode 0700. Outside every try. */
  folder: string;
  entries: FrozenEntry[];
  /** SHA-256 of the measure command's text. */
  commandSha256: string;
  /** The script value at freeze time, for script entries (kept in the manifest, not copied). */
  scriptValues: Record<string, string>;
}

export interface FrozenProblem {
  rel: string;
  reason: string;
}

const safeRel = (rel: string): string => {
  const normalised = path.posix.normalize(rel.replace(/\\/g, '/'));
  if (path.posix.isAbsolute(normalised) || normalised.startsWith('..')) throw new Error(`A measure file must be inside the project: ${rel}`);
  return normalised;
};

/** Reads the value of one script line from package.json text; null when absent or not a string. */
export function scriptValue(packageJson: string, key: string): string | null {
  try {
    const scripts = (JSON.parse(packageJson) as { scripts?: Record<string, unknown> }).scripts;
    const value = scripts?.[key];
    return typeof value === 'string' ? value : null;
  } catch {
    return null;
  }
}

/**
 * Copies the measure's files into a new 0700 folder under the loop's state folder and records their hashes. The source files
 * are read from the project at its start; the project itself is never written.
 */
export async function freezeMeasure(options: { folder: string; projectRoot: string; command: string; specs: FrozenSpec[] }): Promise<FrozenManifest> {
  await fs.mkdir(options.folder, { recursive: true, mode: 0o700 });
  await fs.chmod(options.folder, 0o700);
  const entries: FrozenEntry[] = [];
  const scriptValues: Record<string, string> = {};
  for (const spec of options.specs) {
    if (spec.kind === 'file') {
      const rel = safeRel(spec.rel);
      const bytes = await fs.readFile(path.join(options.projectRoot, rel));
      const target = path.join(options.folder, rel);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      await fs.writeFile(target, bytes, { mode: 0o400 });
      entries.push({ spec: { kind: 'file', rel }, sha256: sha256(bytes) });
    } else {
      const text = await fs.readFile(path.join(options.projectRoot, 'package.json'), 'utf8');
      const value = scriptValue(text, spec.key);
      if (value === null) throw new Error(`package.json has no script named ${spec.key}`);
      scriptValues[spec.key] = value;
      entries.push({ spec: { kind: 'script', rel: 'package.json', key: spec.key }, sha256: sha256(value) });
    }
  }
  return { folder: options.folder, entries, commandSha256: sha256(options.command), scriptValues };
}

/** Checks the frozen copies and the command text against the manifest. A change here stops the loop. */
export async function verifyFrozen(manifest: FrozenManifest, command: string): Promise<FrozenProblem[]> {
  const problems: FrozenProblem[] = [];
  if (sha256(command) !== manifest.commandSha256) problems.push({ rel: 'the measure command', reason: 'its text changed' });
  for (const entry of manifest.entries) {
    if (entry.spec.kind === 'file') {
      try {
        const bytes = await fs.readFile(path.join(manifest.folder, entry.spec.rel));
        if (sha256(bytes) !== entry.sha256) problems.push({ rel: entry.spec.rel, reason: 'the frozen copy changed' });
      } catch {
        problems.push({ rel: entry.spec.rel, reason: 'the frozen copy is missing' });
      }
    }
  }
  return problems;
}

/** Writes the frozen bytes into a try's folder, so the measure runs on the frozen files only. */
export async function restoreFrozen(manifest: FrozenManifest, tryDir: string): Promise<void> {
  for (const entry of manifest.entries) {
    if (entry.spec.kind !== 'file') continue;
    const source = await fs.readFile(path.join(manifest.folder, entry.spec.rel));
    const target = path.join(tryDir, entry.spec.rel);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, source);
  }
}

/**
 * Checks a try's copies of the measure files against the frozen hashes. Used after restoreFrozen (must match) and before
 * each measure. A script entry checks only its own key.
 */
export async function checkTryCopies(manifest: FrozenManifest, tryDir: string): Promise<FrozenProblem[]> {
  const problems: FrozenProblem[] = [];
  for (const entry of manifest.entries) {
    if (entry.spec.kind === 'file') {
      try {
        const bytes = await fs.readFile(path.join(tryDir, entry.spec.rel));
        if (sha256(bytes) !== entry.sha256) problems.push({ rel: entry.spec.rel, reason: 'changed the measure' });
      } catch {
        problems.push({ rel: entry.spec.rel, reason: 'the measure file is missing in the try' });
      }
    } else {
      const text = await fs.readFile(path.join(tryDir, 'package.json'), 'utf8').catch(() => '');
      const value = scriptValue(text, entry.spec.key);
      if (value === null || sha256(value) !== entry.sha256) problems.push({ rel: 'package.json', reason: `changed the script "${entry.spec.key}" the measure runs` });
    }
  }
  return problems;
}

/**
 * The try's changed files that are measure files. A changed file counts only when its copy differs from the frozen copy,
 * so a change that leaves a measure file byte-identical is not a violation. package.json counts only when its measure script changed.
 */
export async function measureViolations(manifest: FrozenManifest, tryDir: string, changedRel: string[]): Promise<FrozenProblem[]> {
  const touched = new Set(changedRel.map((rel) => rel.replace(/\\/g, '/')));
  const relevant = manifest.entries.filter((entry) => (entry.spec.kind === 'file' ? touched.has(entry.spec.rel) : touched.has('package.json')));
  if (relevant.length === 0) return [];
  return checkTryCopies({ ...manifest, entries: relevant }, tryDir);
}

/**
 * Suggests the measure's files from the command text: any token that names a file in the project, and for `npm run <name>` or
 * `pnpm <name>` style commands, the package.json script line. The person sees this list and confirms it at the start.
 */
export async function proposeMeasureSpecs(command: string, projectRoot: string): Promise<FrozenSpec[]> {
  const specs: FrozenSpec[] = [];
  const tokens = command.split(/\s+/).map((t) => t.replace(/^['"]|['"]$/g, '')).filter(Boolean);
  for (const token of tokens) {
    if (token.startsWith('-') || token.includes('=') || token.startsWith('$')) continue;
    let rel: string;
    try {
      rel = safeRel(token);
    } catch {
      continue;
    }
    if (rel === 'package.json') continue;
    const stat = await fs.stat(path.join(projectRoot, rel)).catch(() => null);
    if (stat?.isFile()) specs.push({ kind: 'file', rel });
  }
  const run = tokens.findIndex((t) => t === 'run' || t === 'run-script');
  const manager = tokens[0];
  const key = run >= 0 && tokens[run + 1] ? tokens[run + 1] : manager && /^(pnpm|yarn|bun)$/.test(manager) && tokens[1] ? tokens[1] : null;
  if (key && /^[\w:-]+$/.test(key)) {
    const text = await fs.readFile(path.join(projectRoot, 'package.json'), 'utf8').catch(() => '');
    const value = scriptValue(text, key);
    if (value !== null) {
      specs.push({ kind: 'script', rel: 'package.json', key });
      // The files that script runs are measure files too.
      for (const word of value.split(/\s+/)) {
        let rel: string;
        try {
          rel = safeRel(word.replace(/^['"]|['"]$/g, ''));
        } catch {
          continue;
        }
        if (rel === 'package.json' || specs.some((spec) => spec.kind === 'file' && spec.rel === rel)) continue;
        const stat = await fs.stat(path.join(projectRoot, rel)).catch(() => null);
        if (stat?.isFile()) specs.push({ kind: 'file', rel });
      }
    }
  }
  return specs;
}

import { promises as fs } from 'node:fs';
import path from 'node:path';
import { runFolderName } from './runFolderName';

/**
 * Where a run puts throwaway checks: a script that tries a function, a quick reproduction, a sample input.
 *
 * Live check, 20 Dec 2026: after adding subtract() to math.ts, the agent wrote verify-subtract.ts at the
 * project root with create_files. It was applied as a project change and left in the repository. Claude Code
 * keeps such files in a scratchpad outside the project; Codoptic's checks must import the project, so the
 * folder sits inside it, the writes are not project changes, and each run deletes what it wrote when it ends.
 */
export const AGENT_SCRATCH_DIR = '.agent/scratch';

export function isAgentScratchPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  return normalized.startsWith(`${AGENT_SCRATCH_DIR}/`);
}

const SCRIPT_EXTENSION = /\.(?:[cm]?[jt]sx?|py|rb|sh|bash|php|pl|go|rs)$/i;
// At the repository root: verify-subtract.ts, check_api.py, try-parse.ts, debug-login.js, sanity.sh, probe.ts.
// Inside a folder the same words name real modules (src/auth/verify.ts, lib/debug.ts), so only these count there.
const ROOT_SCRATCH_STEM = /^(?:verify|check|scratch|tmp|temp|try|debug|repro|sanity|probe|quick|adhoc|ad-hoc|playground)(?:$|[-_.])/i;
const SCRATCH_STEM = /^(?:scratch|tmp|temp|adhoc|ad-hoc|playground)(?:$|[-_.])/i;
// At the root, for JavaScript and TypeScript: test_p34_debug2.mjs. No test runner there picks up a name that begins with test_ (Node takes
// test-x, x.test, x-test and x_test), so a check named so is never run again. One long run left 19 of them (2 January 2027).
const UNRUN_TEST = /^test_.*\.[cm]?[jt]sx?$/i;
// foo.scratch.ts, foo-tmp.js
const SCRATCH_SUFFIX = /[-_.](?:scratch|tmp|temp)$/i;
// A file under a tests or scripts folder is one the project keeps, whatever its name.
const KEPT_FOLDER = /(?:^|\/)(?:tests?|__tests__|spec|specs|e2e|scripts|bin|tools)\//i;

/**
 * A new file that reads as a throwaway check: at the repository root, a script whose name starts with verify,
 * check, scratch, tmp, try, debug, repro and the like; anywhere else, one named scratch, tmp or temp. Never a file
 * in a tests or scripts folder. Only a hint: the file is written and the result says where such a check belongs.
 */
export function looksLikeScratchFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (isAgentScratchPath(normalized) || normalized.startsWith('.agent/')) return false;
  if (!SCRIPT_EXTENSION.test(normalized) || KEPT_FOLDER.test(normalized)) return false;
  const stem = path.posix.basename(normalized).replace(SCRIPT_EXTENSION, '');
  const atRoot = !normalized.includes('/');
  return (atRoot ? ROOT_SCRATCH_STEM : SCRATCH_STEM).test(stem) || (atRoot && UNRUN_TEST.test(normalized)) || SCRATCH_SUFFIX.test(stem);
}

/**
 * A script put straight into .agent/, which holds Codoptic's own files. It is a throwaway check in the wrong place: one was offered to the
 * person as part of a to-do list and kept with it (2 January 2027).
 */
export function misplacedScratch(filePath: string): string | null {
  const name = /^(?:\.\/)?\.agent\/([^/]+)$/.exec(filePath.replace(/\\/g, '/'))?.[1];
  if (!name || !SCRIPT_EXTENSION.test(name)) return null;
  return `Nothing was written. ${filePath} would stay in the person's project as part of the change. A throwaway check goes under ${AGENT_SCRATCH_DIR}/ (for example ${AGENT_SCRATCH_DIR}/${name}) and is deleted when the run ends; a check that should stay belongs in the project's test files.`;
}

/** The tool result for a refused scratch file: where to put it instead, and how to keep a check that should last. */
export function scratchFileMessage(filePath: string): string {
  const base = path.posix.basename(filePath.replace(/\\/g, '/'));
  return (
    `${filePath} is written, and its name reads like a throwaway check, which would stay in the project as a change. ` +
    `If it is one, move it under ${AGENT_SCRATCH_DIR}/ (for example ${AGENT_SCRATCH_DIR}/${base}): files there can import the project, ` +
    'are not shown as project changes, and are deleted when the run ends; a check that should stay belongs in the project\'s test files, as a real test. ' +
    'If it is part of what was asked for, leave it where it is.'
  );
}

/** Delete the scratch files this run wrote, then the scratch folder and .agent when nothing else is left in them. */
export async function removeScratchFiles(root: string, files: Iterable<string>): Promise<void> {
  const base = path.resolve(root, AGENT_SCRATCH_DIR);
  const dirs = new Set<string>();
  for (const file of files) {
    if (!isAgentScratchPath(file)) continue;
    const absolute = path.resolve(root, file);
    // Never outside the scratch folder, whatever the path says.
    if (!absolute.startsWith(`${base}${path.sep}`)) continue;
    await fs.rm(absolute, { force: true }).catch(() => undefined);
    for (let dir = path.dirname(absolute); dir.startsWith(base); dir = path.dirname(dir)) dirs.add(dir);
  }
  // Deepest first, so a folder is empty by the time its parent is checked.
  const ordered = [...dirs, path.resolve(root, '.agent')].sort((a, b) => b.length - a.length);
  for (const dir of ordered) {
    const left = await fs.readdir(dir).catch(() => null);
    if (left && left.length === 0) await fs.rmdir(dir).catch(() => undefined);
  }
}

/** Removes a folder while it is empty, then the folders above it that this leaves empty, up to and including `top`. */
export async function removeEmptyFolders(folder: string, top: string): Promise<void> {
  const last = path.resolve(top);
  for (let dir = path.resolve(folder); dir === last || dir.startsWith(`${last}${path.sep}`); dir = path.dirname(dir)) {
    // rmdir refuses a folder that holds anything.
    if (!(await fs.rmdir(dir).then(() => true, () => false))) return;
  }
}

/** Delete this run's helper test folder, then .agent/tests and .agent themselves if nothing else is left. */
export async function removeRunTestScripts(root: string, runId: string): Promise<void> {
  const testsDir = path.join(root, '.agent', 'tests');
  await fs.rm(path.join(testsDir, runFolderName(runId)), { recursive: true, force: true });
  await removeEmptyFolders(testsDir, path.join(root, '.agent'));
}

import { promises as fs } from 'node:fs';
import path from 'node:path';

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
// foo.scratch.ts, foo-tmp.js
const SCRATCH_SUFFIX = /[-_.](?:scratch|tmp|temp)$/i;
// A file under a tests or scripts folder is one the project keeps, whatever its name.
const KEPT_FOLDER = /(?:^|\/)(?:tests?|__tests__|spec|specs|e2e|scripts|bin|tools)\//i;

/**
 * A new file that reads as a throwaway check: at the repository root, a script whose name starts with verify,
 * check, scratch, tmp, try, debug, repro and the like; anywhere else, one named scratch, tmp or temp. Never a file
 * in a tests or scripts folder, and never a file the person named in the request, whatever it is called.
 */
export function looksLikeScratchFile(filePath: string, userRequest = ''): boolean {
  const normalized = filePath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (isAgentScratchPath(normalized) || normalized.startsWith('.agent/')) return false;
  if (!SCRIPT_EXTENSION.test(normalized) || KEPT_FOLDER.test(normalized)) return false;
  const base = path.posix.basename(normalized);
  const stem = base.replace(SCRIPT_EXTENSION, '');
  const atRoot = !normalized.includes('/');
  if (!(atRoot ? ROOT_SCRATCH_STEM : SCRATCH_STEM).test(stem) && !SCRATCH_SUFFIX.test(stem)) return false;
  const request = userRequest.toLowerCase();
  return !(request.includes(base.toLowerCase()) || request.includes(normalized.toLowerCase()));
}

/** The tool result for a refused scratch file: where to put it instead, and how to keep a check that should last. */
export function scratchFileMessage(filePath: string): string {
  const base = path.posix.basename(filePath.replace(/\\/g, '/'));
  return (
    `${filePath} looks like a throwaway check, and it would be left in the project as a change. Nothing was written. ` +
    `Write it under ${AGENT_SCRATCH_DIR}/ instead (for example ${AGENT_SCRATCH_DIR}/${base}): files there can import the project, ` +
    'are not shown as project changes, and are deleted when the run ends. A check that should stay belongs in the project\'s test files, as a real test. ' +
    'If this file belongs in the project (the person asked for it, or it is part of what you are building), write it again to the same path and it is kept.'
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

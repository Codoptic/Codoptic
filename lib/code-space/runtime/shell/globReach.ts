/**
 * Whether a write target written as a pattern (`.git/h?oks/pre-commit`, `.git/{hooks,x}/pre-commit`, `AGEN*.md`) can reach
 * a file the shell policy protects. The shell expands the pattern before the write, so the policy has to judge what it
 * could become (QA pass 2, QA2-05). The patterns are matched against names, not the disk, because the file may not exist yet.
 */

interface Probe {
  segments: string[];
  /** A folder: anything below it counts. A file must be matched whole. */
  folder: boolean;
}

/** Trust and token state, refused at every level. */
const DENIED_PROBES: Probe[] = [
  { segments: ['.codoptic-cache'], folder: true },
  { segments: ['.codoptic', 'trust.json'], folder: false },
];

/** Files that shape later runs, asked about at every level. Keep in step with protectedPaths.ts. */
const PROTECTED_PROBES: Probe[] = [
  { segments: ['.codoptic'], folder: true },
  { segments: ['.cursor', 'rules'], folder: true },
  { segments: ['.git', 'hooks'], folder: true },
  { segments: ['.git', 'config'], folder: false },
  { segments: ['.agent', 'hooks.json'], folder: false },
];

/** Names that are protected at any depth. */
const PROTECTED_NAMES = ['AGENTS.md', 'AGENTS.override.md', 'CLAUDE.md', 'INSTRUCTIONS.md', 'PROJECT_RULES.md', 'mcp.json', '.mcp.json'];

export function hasPattern(text: string): boolean {
  return /[*?[\]{}]/.test(text);
}

/** `a{b,c}d` as `abd` and `acd`. A brace group with no comma stays as written. At most 64 results. */
function expandBraces(pattern: string, limit = 64): string[] {
  const open = pattern.indexOf('{');
  if (open < 0) return [pattern];
  let depth = 0;
  let close = -1;
  for (let i = open; i < pattern.length; i += 1) {
    if (pattern[i] === '{') depth += 1;
    else if (pattern[i] === '}' && (depth -= 1) === 0) { close = i; break; }
  }
  if (close < 0) return [pattern];
  const body = pattern.slice(open + 1, close);
  const options: string[] = [];
  let level = 0;
  let current = '';
  for (const ch of body) {
    if (ch === '{') level += 1;
    if (ch === '}') level -= 1;
    if (ch === ',' && level === 0) { options.push(current); current = ''; } else current += ch;
  }
  options.push(current);
  if (options.length < 2) {
    return expandBraces(pattern.slice(close + 1), limit).map((rest) => `${pattern.slice(0, close + 1)}${rest}`);
  }
  const out: string[] = [];
  for (const option of options) {
    for (const rest of expandBraces(`${pattern.slice(0, open)}${option}${pattern.slice(close + 1)}`, limit)) {
      out.push(rest);
      if (out.length >= limit) return out;
    }
  }
  return out;
}

function isValidClass(body: string): boolean {
  try {
    new RegExp(`[${body}]`);
    return true;
  } catch {
    return false;
  }
}

/** One path segment of a pattern as a regular expression, case-insensitive because the default macOS file system is. */
function segmentRegExp(segment: string): RegExp {
  let out = '';
  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i]!;
    if (ch === '*') out += '[^/]*';
    else if (ch === '?') out += '[^/]';
    else if (ch === '[') {
      const end = segment.indexOf(']', i + 2);
      if (end < 0) out += '\\[';
      else {
        const body = segment.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\');
        if (isValidClass(body)) {
          out += `[${body}]`;
          i = end;
        } else {
          // A range out of order (`[i-1]` in `node -e "...str[i-1]..."`) is no bracket expression the shell can match,
          // so the text stands for itself. Building it threw, and the whole command failed before it ran (re-bench r5).
          out += '\\[';
        }
      }
    } else out += ch.replace(/[.+^${}()|\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`, 'i');
}

function reaches(pattern: string[], probe: Probe, pi = 0, di = 0): boolean {
  if (di === probe.segments.length) return probe.folder || pi === pattern.length;
  if (pi === pattern.length) return false;
  if (pattern[pi] === '**') return reaches(pattern, probe, pi + 1, di) || reaches(pattern, probe, pi, di + 1);
  return segmentRegExp(pattern[pi]!).test(probe.segments[di]!) && reaches(pattern, probe, pi + 1, di + 1);
}

/** A last segment made only of wildcards (`*`, `??`) says nothing about the name, so it does not count as reaching a named file. */
const ONLY_WILDCARDS = /^[*?]+$/;

/**
 * 'deny' when the pattern can reach Codoptic's trust or token state, 'ask' when it can reach a protected file, else null.
 * `relative` is the project-relative path as written, with forward slashes.
 */
export function globReach(relative: string): 'deny' | 'ask' | null {
  if (!hasPattern(relative)) return null;
  const variants = expandBraces(relative.replace(/^\.\//, '')).map((variant) => variant.split('/').filter(Boolean));
  for (const pattern of variants) {
    if (DENIED_PROBES.some((probe) => reaches(pattern, probe))) return 'deny';
  }
  for (const pattern of variants) {
    if (PROTECTED_PROBES.some((probe) => reaches(pattern, probe))) return 'ask';
    const last = pattern[pattern.length - 1];
    if (last && last !== '**' && !ONLY_WILDCARDS.test(last)) {
      const regexp = segmentRegExp(last);
      if (PROTECTED_NAMES.some((name) => regexp.test(name))) return 'ask';
    }
  }
  return null;
}

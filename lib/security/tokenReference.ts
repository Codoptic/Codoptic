/**
 * Does a model-written command line name the per-launch API token, its folder, or the approval cookie?
 *
 * The token file is readable by the same OS user the agent's shell runs as, so the command policies
 * refuse any line that could reach it. A literal match is not enough: `cat .codopt*\/api-tok*` names the
 * same file through a glob (audit API-H1). A glob word is matched against the protected paths the way
 * the shell would expand it at the project root: a dotfile is not matched by a leading `*` (the shell
 * does not expand `*` to `.codoptic-cache`), and a literal directory prefix such as `../proj/` is not
 * resolved, only the part after it is matched.
 *
 * Limits: variables built from pieces (`$x`), command substitution and shell-built names are not
 * resolved here. The approval endpoints do not rely on this check (lib/security/approvalAuthority.ts);
 * it stops the agent reading the token by accident or on a simple request.
 */
/**
 * The user's own Codoptic state: the trust record (lib/code-space/runtime/workspaceTrust.ts) and the parked-call
 * store (~/.codoptic/projects). A model-written command must not write the first (it would grant trust to itself)
 * or read the second (it holds parked calls). A project's own .codoptic/skills folder is not covered.
 */
const USER_STATE = /trust\.json|\.codoptic\/(projects|trust)|(~|\$HOME|\/Users\/[^/\s]+|\/home\/[^/\s]+)\/\.codoptic(?![-\w])/i;
const TOKEN_LITERAL = /api-token|codoptic_session|codoptic_approval|\.codoptic-cache|codoptic sign-in|dump-keychain/i;

/** Paths the expansion of a glob at the project root could name. Files are listed, folders too. */
const PROTECTED_PATHS = ['.codoptic-cache', '.codoptic-cache/api-token'];

const GLOB_CHARS = /[*?[{]/;

function isValidClass(body: string): boolean {
  try {
    new RegExp(`[${body}]`);
    return true;
  } catch {
    return false;
  }
}

/** Converts one glob segment list to an anchored regex. Unbalanced or invalid brackets are literal characters. */
function globToRegex(glob: string): RegExp {
  let out = '';
  let segmentStart = true;
  for (let i = 0; i < glob.length; i += 1) {
    const c = glob[i]!;
    if (c === '*') {
      out += segmentStart ? '(?!\\.)[^/]*' : '[^/]*';
      segmentStart = false;
    } else if (c === '?') {
      out += '[^/]';
      segmentStart = false;
    } else if (c === '[') {
      const end = glob.indexOf(']', i + 1);
      const body = end > i + 1 ? glob.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\') : '';
      // A range out of order (`str[i-1]` inside `node -e "..."`) matches nothing in the shell, so it is literal text;
      // building it as a class threw, and the whole command failed before it ran (re-bench round 5).
      if (body && isValidClass(body)) {
        out += `[${body}]`;
        i = end;
      } else {
        out += '\\[';
      }
      segmentStart = false;
    } else if (c === '{') {
      const end = glob.indexOf('}', i + 1);
      if (end > i + 1) {
        const alternatives = glob.slice(i + 1, end).split(',').map((alt) => alt.replace(/[.+^${}()|[\]\\*?]/g, '\\$&'));
        out += `(?:${alternatives.join('|')})`;
        i = end;
      } else {
        out += '\\{';
      }
      segmentStart = false;
    } else if (c === '/') {
      out += '\\/';
      segmentStart = true;
    } else {
      out += c.replace(/[.+^${}()|\\\]]/g, '\\$&');
      segmentStart = false;
    }
  }
  return new RegExp(`^${out}$`, 'i');
}

/** The part of a glob word that is matched from the project root: the literal directory prefix is dropped. */
function rootRelativeGlob(word: string): string {
  const firstGlob = word.search(GLOB_CHARS);
  const literal = word.slice(0, firstGlob);
  const slash = literal.lastIndexOf('/');
  return slash >= 0 ? word.slice(slash + 1) : word;
}

export function referencesTokenLocation(text: string): boolean {
  // Quotes and backslashes only split a word for the shell: "cat .codopt""ic-cache/api-token" is one path.
  const plain = text.replace(/["'\\]/g, '');
  if (TOKEN_LITERAL.test(plain) || USER_STATE.test(plain)) return true;
  for (const word of plain.split(/\s+/)) {
    if (!word || !GLOB_CHARS.test(word)) continue;
    const pattern = globToRegex(rootRelativeGlob(word));
    if (PROTECTED_PATHS.some((candidate) => pattern.test(candidate))) return true;
  }
  return false;
}

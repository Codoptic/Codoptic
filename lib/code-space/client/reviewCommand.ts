/** `/review`, `/code-review`, `/security-review`, `/review <branch>` or `/review #12` in the composer. Anything else is not the command. */
export type ReviewRequest = (
  | { kind: 'uncommitted' }
  | { kind: 'branch'; branch: string; base?: string }
  | { kind: 'pull_request'; number: number }
) & { focus?: 'security'; fix?: true };

const REVIEW_COMMANDS = new Set(['/review', '/code-review', '/security-review']);

export function parseReviewCommand(input: string): ReviewRequest | null {
  const parts = input.trim().split(/\s+/);
  const command = parts[0];
  if (!command || !REVIEW_COMMANDS.has(command)) return null;
  const rest = parts.slice(1);
  const focus = command === '/security-review' ? { focus: 'security' as const } : {};
  let base: string | undefined;
  let stack = false;
  let fix = false;
  const words: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--stack') {
      if (stack) return null;
      stack = true;
      continue;
    }
    if (rest[i] === '--fix') {
      if (fix) return null;
      fix = true;
      continue;
    }
    if (rest[i] === '--base') {
      const next = rest[i + 1];
      if (!next || next.startsWith('-') || base) return null;
      base = next;
      i++;
      continue;
    }
    if (rest[i]!.startsWith('-')) return null;
    words.push(rest[i]!);
  }
  if (words.length > 1) return null;
  if (stack && !base) return null;
  const extra = fix ? { fix: true as const } : {};
  const target = words[0];
  if (!target) return base || stack ? null : { kind: 'uncommitted', ...focus, ...extra };
  const number = /^#?(\d+)$/.exec(target)?.[1];
  if (number) return base ? null : { kind: 'pull_request', number: Number(number), ...focus, ...extra };
  return { kind: 'branch', branch: target, ...(base ? { base } : {}), ...focus, ...extra };
}

/** The change to review, without the security focus that travels beside it. */
export function reviewSourceOf(request: ReviewRequest): { kind: 'uncommitted' } | { kind: 'branch'; branch: string; base?: string } | { kind: 'pull_request'; number: number } {
  if (request.kind === 'branch') return { kind: 'branch', branch: request.branch, ...(request.base ? { base: request.base } : {}) };
  if (request.kind === 'pull_request') return { kind: 'pull_request', number: request.number };
  return { kind: 'uncommitted' };
}

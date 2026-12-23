/** `/review`, `/review <branch>` or `/review #12` in the composer. Anything else is not the command. */
export type ReviewRequest = { kind: 'uncommitted' } | { kind: 'branch'; branch: string } | { kind: 'pull_request'; number: number };

export function parseReviewCommand(input: string): ReviewRequest | null {
  const [command, ...rest] = input.trim().split(/\s+/);
  if (command !== '/review' || rest.length > 1) return null;
  const target = rest[0];
  if (!target) return { kind: 'uncommitted' };
  const number = /^#(\d+)$/.exec(target)?.[1];
  if (number) return { kind: 'pull_request', number: Number(number) };
  return { kind: 'branch', branch: target };
}

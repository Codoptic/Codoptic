import { redactSecretText } from '@/lib/security/secrets';

/**
 * The proof block on a pull request Codoptic opens. Every fact in it comes from recorded evidence (the run's tool results and
 * the diff), never from the agent's own summary. A failed or missing check is shown as such.
 */
export const PROOF_START = '<!-- codoptic-proof:start -->';
export const PROOF_END = '<!-- codoptic-proof:end -->';

export interface CheckEvidence {
  command: string;
  /** Null when the command did not finish. */
  exitCode: number | null;
  /** The output said no tests ran: exit 0 then proves nothing. */
  noTests?: boolean;
}

/** Where the pictures are. Pictures are never uploaded here: on a public repository they are withheld. */
export type PictureSpot = { kind: 'none' } | { kind: 'listed'; paths: string[] } | { kind: 'withheld'; count: number };

export interface ProofInput {
  asked: string;
  changed: string[];
  checks: CheckEvidence[];
  notChecked: string[];
  pictures: PictureSpot;
}

const MAX_LISTED = 20;
const clean = (text: string, max: number): string => redactSecretText(text).replace(/[`<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

/** One line per check: what ran, and what came of it. */
export function checkLine(check: CheckEvidence): string {
  const command = clean(check.command, 160);
  if (check.exitCode === null) return `- ${command}: did not finish`;
  if (check.exitCode !== 0) return `- ${command}: failed (exit ${check.exitCode})`;
  if (check.noTests) return `- ${command}: found no tests to run, so it proves nothing`;
  return `- ${command}: passed (exit 0)`;
}

function pictureLine(pictures: PictureSpot): string {
  if (pictures.kind === 'none') return 'none taken';
  if (pictures.kind === 'withheld') return `${pictures.count} withheld: this repository is public, and the person has not allowed pictures of screens to be published`;
  return `${pictures.paths.length} kept on this Mac, not uploaded: ${pictures.paths.map((path) => clean(path, 200)).join(', ')}`;
}

export function proofSection(input: ProofInput): string {
  const changed = input.changed.slice(0, MAX_LISTED).map((file) => clean(file, 200));
  const more = input.changed.length > MAX_LISTED ? ` and ${input.changed.length - MAX_LISTED} more` : '';
  const checks = input.checks.length ? input.checks.map(checkLine) : ['- No check ran. Treat this change as unverified.'];
  return [
    PROOF_START,
    '## Codoptic proof',
    '',
    `**Asked:** ${clean(input.asked, 400) || '(no text)'}`,
    '',
    `**Changed:** ${input.changed.length} file${input.changed.length === 1 ? '' : 's'}${changed.length ? `: ${changed.join(', ')}${more}` : ''}`,
    '',
    '**Checks:**',
    ...checks,
    '',
    `**Not checked:** ${input.notChecked.length ? input.notChecked.map((item) => clean(item, 200)).join('; ') : 'nothing recorded as unchecked'}`,
    '',
    `**Screenshots:** ${pictureLine(input.pictures)}`,
    '',
    '_Built from the recorded run evidence, not from the agent’s summary._',
    PROOF_END,
  ].join('\n');
}

/** Puts the proof block into a pull request body: replaces an earlier block, or adds one after the body. Keeps the rest as it is. */
export function withProof(body: string, section: string): string {
  const start = body.indexOf(PROOF_START);
  const end = body.indexOf(PROOF_END);
  if (start >= 0 && end > start) return `${body.slice(0, start)}${section}${body.slice(end + PROOF_END.length)}`;
  return `${body.trimEnd()}\n\n${section}\n`;
}

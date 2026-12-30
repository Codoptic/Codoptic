import { redactSecretText } from '@/lib/security/secrets';

/**
 * The proof block on a pull request Codoptic opens. Every fact in it comes from recorded evidence (the run's tool results and
 * the diff), never from the agent's own summary. A failed or missing check is shown as such.
 */
export const PROOF_START = '<!-- codoptic-proof:start -->';
export const PROOF_END = '<!-- codoptic-proof:end -->';

export interface CheckEvidence {
  command: string;
  /**
   * From the run's recorded results. `ran_before_last_change`: the last result is older than the last edit, so it proves nothing
   * about the change as it is now.
   */
  result: 'passed' | 'failed' | 'ran_before_last_change' | 'did_not_finish';
}

/** Where the pictures are. `pending` while they are pushed, and the description is updated after. */
export type PictureSpot =
  | { kind: 'none' }
  | { kind: 'pending' }
  | { kind: 'pushed'; urls: string[] }
  | { kind: 'withheld'; count: number }
  | { kind: 'failed'; why: string };

export interface ProofInput {
  asked: string;
  changed: string[];
  checks: CheckEvidence[];
  notChecked: string[];
  pictures: PictureSpot;
}

const MAX_LISTED = 20;
/** Local folders on this machine, which a description must not show (the pictures and copies live there). */
const LOCAL_PATH = /(?:~|\/(?:Users|home|private|var|tmp|Volumes|root))\/[^\s'"`<>()]*/g;
const clean = (text: string, max: number): string => redactSecretText(text).replace(LOCAL_PATH, '[local folder]').replace(/[`<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

/** One line per check: what ran, and what came of it. */
export function checkLine(check: CheckEvidence): string {
  const command = clean(check.command, 160);
  switch (check.result) {
    case 'passed':
      return `- ${command}: passed`;
    case 'failed':
      return `- ${command}: FAILED (its last run reported an error)`;
    case 'ran_before_last_change':
      return `- ${command}: ran before the last change, so it is not proof for the change as it is. Run it again.`;
    case 'did_not_finish':
      return `- ${command}: did not finish`;
  }
}

function pictureLines(pictures: PictureSpot): string[] {
  switch (pictures.kind) {
    case 'none':
      return ['none taken'];
    case 'pending':
      return ['being pushed'];
    case 'withheld':
      return [`${pictures.count} withheld: this repository is public, and pictures of screens are not shown on public pull requests unless the project setting is on`];
    case 'failed':
      return [`could not be pushed: ${clean(pictures.why, 200)}`];
    case 'pushed':
      return pictures.urls.map((url, index) => `![screenshot ${index + 1}](${url})`);
  }
}

export function proofSection(input: ProofInput): string {
  const changed = input.changed.slice(0, MAX_LISTED).map((file) => clean(file, 200));
  const more = input.changed.length > MAX_LISTED ? ` and ${input.changed.length - MAX_LISTED} more` : '';
  const checks = input.checks.length ? input.checks.map(checkLine) : ['- No check ran. Treat this change as unverified.'];
  const pictures = pictureLines(input.pictures);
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
    `**Screenshots:** ${pictures[0]}`,
    ...pictures.slice(1),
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

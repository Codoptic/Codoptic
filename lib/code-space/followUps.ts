/**
 * Suggested next messages a finished reply names. Optional on attempt_completion: a missing or badly shaped value gives none.
 * Each one is only text in the message box for the person to edit; nothing here sends or approves anything.
 */
export const FOLLOW_UP_MAX_COUNT = 3;
export const FOLLOW_UP_MAX_CHARS = 80;

/** A slash command or anything that reads as approving, allowing or confirming an action is never offered as a suggestion. */
const APPROVAL_WORDS = /\b(approv\w*|allow\w*|confirm\w*|yes,?\s+(go|do|send|delete|buy|run|push|merge|deploy|publish|pay))\b/i;

export function sanitiseFollowUps(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const kept: string[] = [];
  for (const item of input) {
    if (typeof item !== 'string') continue;
    const line = item.replace(/\s+/g, ' ').trim();
    if (!line || line.length > FOLLOW_UP_MAX_CHARS || /[\r\n]/.test(item)) continue;
    if (line.startsWith('/') || APPROVAL_WORDS.test(line)) continue;
    kept.push(line);
    if (kept.length === FOLLOW_UP_MAX_COUNT) break;
  }
  return kept;
}

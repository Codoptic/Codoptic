/**
 * Approaches a run dropped, and why. Only certain sources count, so a false entry never tells the agent to avoid something it should do:
 * a line that begins "Ruled out:", a decision written as "Rejected: <approach> because <reason>", and an edit that was reverted
 * (named by the reason its own edit gave). Ordinary prose is never read for this.
 */

/** An approach the run tried and dropped, and why. Read by the mission record too (see latestRuledOut). */
export interface RuledOutApproach {
  approach: string;
  reason: string;
}

/** Ruled-out approaches kept: the latest, one line each. */
export const RULED_OUT_KEPT = 12;

export interface RuledOutEntry extends RuledOutApproach {
  /** The approach in comparable form: an edit that carries the same reason later is the same approach. */
  key: string;
  /** Set when an edit with this approach's reason came again and a check passed after it: it was done after all, so it goes. */
  reapplied: boolean;
}

export function keyOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

const clean = (text: string): string => text.replace(/^[\s:,;—–-]+|[\s:,;—–-]+$/g, '').replace(/\.$/, '').trim();

/** Splits "X because Y", "X since Y" or "X - Y" into the approach and the reason. Null when either part is missing or too short to mean anything. */
function splitApproach(text: string, minWords = 2): RuledOutApproach | null {
  const parts = clean(text).split(/\s+(?:because|since)\s+|\s+[—–-]\s+/i);
  if (parts.length < 2) return null;
  const approach = clean(parts[0]!);
  const reason = clean(parts.slice(1).join(' ; '));
  if (approach.split(/\s+/).length < minWords || reason.split(/\s+/).length < minWords) return null;
  return { approach: approach.slice(0, 160), reason: reason.slice(0, 200) };
}

/**
 * Lines of the run's own message that begin "Ruled out: <approach> because <reason>". A bullet, a number, a quote mark, and bold or
 * italic around the words are allowed. "Ruled out: nothing yet" (or none, no, not yet as the whole approach) gives nothing.
 */
export function ruledOutFromLines(text: string): RuledOutApproach[] {
  const found: RuledOutApproach[] = [];
  for (const line of text.split('\n')) {
    const body = line
      .trim()
      .replace(/^(?:\s|[-*+•>]|\d+[.)]|["“'_*])+/, '')
      .replace(/\*+/g, '')
      .replace(/(^|\s)_{1,2}(?=ruled out)/gi, '$1')
      .replace(/_{1,2}(?=\s*:)/g, '')
      .replace(/^_+|_+$/g, '')
      .replace(/["“”']+$/, '')
      .trim();
    const match = /^ruled out\s*:\s*(.+)$/i.exec(body);
    if (!match) continue;
    const head = match[1]!.split(/\s+(?:because|since)\s+|\s+[—–-]\s+/i)[0]!.trim();
    if (/^(nothing|none|no|not yet)(\s+yet)?[.!]?$/i.test(head)) continue;
    // A line the agent wrote as "Ruled out:" on purpose may name the approach in one word (caching, Redis).
    const parsed = splitApproach(match[1]!, 1);
    if (parsed) found.push(parsed);
  }
  return found;
}

/** A record_decision written as "Rejected: <approach> because <reason>", the form the tool's own description asks for. */
export function ruledOutFromDecision(input: Record<string, unknown>): RuledOutApproach | null {
  if (input.kind !== 'decision' || typeof input.text !== 'string') return null;
  const match = /^\s*rejected:\s*(.+)$/i.exec(input.text);
  return match ? splitApproach(match[1]!) : null;
}

/** The approach, as a note would name it: the reasons the reverted edits gave, joined. */
export function revertedApproach(reasons: string[]): RuledOutApproach | null {
  const approach = [...new Set(reasons.map((reason) => reason.trim()).filter(Boolean))].join('; ');
  return approach.length >= 3 ? { approach: approach.slice(0, 160), reason: '' } : null;
}

/**
 * What the chat says about one change the agent made: the plain summary, with any internal tool name taken out. A person
 * sees what changed, never how the agent named the step.
 */
export function toolWords(summary: string, ok: boolean): string {
  // What a read step brings back is the board's own code, and a refused step is written for the agent, which tries another way.
  if (summary.trimStart().startsWith('<')) return 'Read the board';
  if (!ok && /\b[a-z]+(?:_[a-z0-9]+)+/.test(summary)) return 'One step did not work, so the agent tried another way';
  const plain = summary.replace(/\b[a-z]+(?:_[a-z0-9]+)+:?\s*/g, '').trim();
  if (plain) return plain;
  return ok ? 'Made the change' : 'That change did not work';
}

/**
 * What the chat says about one change the agent made: the plain summary, with any internal tool name taken out. A person
 * sees what changed, never how the agent named the step.
 */
export function toolWords(summary: string, ok: boolean): string {
  const plain = summary.replace(/\b[a-z]+(?:_[a-z0-9]+)+:?\s*/g, '').trim();
  if (plain) return plain;
  return ok ? 'Made the change' : 'That change did not work';
}

/**
 * The /improve command (V2 piece 2, point 1b): `/improve <sentence>` asks for a measure card through the propose route and shows it
 * at once; `/improve` alone shows an empty card. Nothing here starts a goal.
 */
export function parseImproveCommand(value: string): { sentence: string } | null {
  const match = /^\/improve(?:\s+([\s\S]*))?$/i.exec(value.trim());
  if (!match) return null;
  return { sentence: (match[1] ?? '').trim() };
}

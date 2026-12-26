import type { SlashCommand } from './commandRequests';

/** The most options the picker holds. It scrolls. */
export const MAX_PICKER_OPTIONS = 200;

/**
 * The command name being typed before the caret, or null when there is none. A name starts with `/` at the start of the
 * message or after a space, so a path or a fraction never opens the list. `leading` says whether only other commands
 * stand before it: there it runs, further on it is named for the agent to judge.
 */
export function slashToken(beforeCaret: string): { query: string; leading: boolean } | null {
  const match = /(?:^|\s)\/([A-Za-z0-9:-]*)$/.exec(beforeCaret);
  if (!match) return null;
  const before = beforeCaret.slice(0, beforeCaret.length - match[1]!.length - 1);
  return { query: match[1]!, leading: /^\s*(?:\/[a-z][a-z0-9:-]*\s+)*$/.test(before) };
}

/** Commands whose name starts with the query, then, at the start of a message, those containing it. */
export function filterCommands(commands: readonly SlashCommand[], query: string, leading = true): SlashCommand[] {
  const needle = query.toLowerCase();
  // A pack's skill is found by its own name too: /qa finds liam-skills:qa-tester.
  const names = (command: SlashCommand) => [command.name, ...(needle ? [...(command.aliases ?? []), command.name.split(':')[1] ?? '', command.name.replace(':', '-')] : [])];
  const prefix = commands.filter((command) => names(command).some((name) => name.toLowerCase().startsWith(needle)));
  const inside = leading ? commands.filter((command) => !prefix.includes(command) && command.name.toLowerCase().includes(needle)) : [];
  return [...prefix, ...inside].slice(0, MAX_PICKER_OPTIONS);
}

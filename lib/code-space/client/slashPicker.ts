import type { SlashCommand } from './commandRequests';

/** The most options the picker lists at once. */
export const MAX_PICKER_OPTIONS = 8;

/**
 * The partial command name being typed, or null when the picker should not show. A prompt qualifies only while it is a
 * single line that starts with `/` and has no space yet: once a space appears the command name is settled.
 */
export function slashQuery(prompt: string): string | null {
  if (!prompt.startsWith('/')) return null;
  if (/[\r\n]/.test(prompt)) return null;
  if (/\s/.test(prompt)) return null;
  return prompt.slice(1);
}

/** Commands whose name starts with the query, then those containing it, case-insensitively, at most eight. */
export function filterCommands(commands: readonly SlashCommand[], query: string): SlashCommand[] {
  const needle = query.toLowerCase();
  const prefix: SlashCommand[] = [];
  const substring: SlashCommand[] = [];
  for (const command of commands) {
    const name = command.name.toLowerCase();
    if (name.startsWith(needle)) prefix.push(command);
    else if (name.includes(needle)) substring.push(command);
  }
  return [...prefix, ...substring].slice(0, MAX_PICKER_OPTIONS);
}

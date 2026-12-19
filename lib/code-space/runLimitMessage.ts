/** Opening words of the agent error the server sends when every run slot is taken. Shared with the runtime that builds it. */
export const RUN_LIMIT_MESSAGE_PREFIX = 'Too many runs are active';

/** True when a message (with or without the "⚠ " display prefix) is the run-limit refusal. */
export function isRunLimitMessage(text: string): boolean {
  return text.trim().startsWith(RUN_LIMIT_MESSAGE_PREFIX);
}

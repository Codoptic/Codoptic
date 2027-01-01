/**
 * What an app view left for the model, put after the person's message where the model reads it. It is never part of the request itself
 * (agentRuntime.ts takes it out), and it follows the note that later readers of the person's words cut from.
 */
export function appNoteOf(request: { appNote?: string }): string {
  return request.appNote ? `\n\n${request.appNote}` : '';
}

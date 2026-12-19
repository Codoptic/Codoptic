/**
 * Classifies bench tool events. Kept pure so the rules are tested: a substring match on tool names counted
 * `task` as a question (it contains "ask") and `write_plan_artifact` as an edit (it contains "write").
 */

/** A tool name that asks the person a question. Matches a word that starts the name or follows an underscore. */
const ASK_TOOL = /(^|_)(ask|clarif|question)/;

export function isAskTool(name: string): boolean {
  return ASK_TOOL.test(name);
}

/** The tools that change files in the project. Other names, such as write_plan_artifact, are not edits. */
const EDIT_TOOLS: ReadonlySet<string> = new Set(['edit_file', 'create_files']);

export function isEditTool(name: string): boolean {
  return EDIT_TOOLS.has(name);
}

/**
 * A recoverable failure is one the model can act on and retry, so it is not a tool error. Only a failure
 * the model cannot recover from counts as one. A recoverable event can also carry an error message, so
 * `recoverable` is checked first.
 */
/**
 * A headless run has nobody to answer a question, so a run that stops on one gets one nudge to carry on. Not when the
 * task is graded on the agent asking: the nudge would make it act on a request it was right to question.
 */
export function shouldNudge(state: { expectsAsk?: boolean; askedUser: boolean; askedAtStart: boolean; alreadyNudged: boolean; isLastTurn: boolean }): boolean {
  if (state.expectsAsk) return false;
  return state.askedUser && !state.askedAtStart && !state.alreadyNudged && state.isLastTurn;
}

export function toolFailure(event: { error?: unknown; recoverable?: unknown }): 'hard' | 'recoverable' | null {
  if (event.recoverable) return 'recoverable';
  if (event.error) return 'hard';
  return null;
}

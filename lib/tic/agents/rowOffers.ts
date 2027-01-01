/**
 * Which rows of the last Try it offer which button. Pure: the browser imports it, so it must not import the store.
 */
import type { TryOutcome } from './lastTry';

/** C14: only a row from a one-off run can become an example. Any other row could only fail against itself. */
export function canSaveAsExample(outcome: TryOutcome): boolean {
  return outcome === 'ran';
}

/** C14: a row the agent did not meet can have its expected result corrected, in the example it came from. */
export function canCorrect(outcome: TryOutcome): boolean {
  return outcome === 'not met';
}

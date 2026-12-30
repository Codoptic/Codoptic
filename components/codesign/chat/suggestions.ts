/**
 * Three things a person might ask the design chat, chosen for what is open: the selection when there is one, otherwise the
 * board. Short, plain, in the words the person would use. Pure, so the choice is tested without a page.
 */
import type { ChatScope } from './props';

export function suggestionsFor(scope: ChatScope): string[] {
  if (scope.selectedId) return ['Make this bolder', 'Match this to the rest of the board', 'Check this for faults'];
  const unit = scope.kind && /screen/i.test(scope.kind) ? 'screen' : 'board';
  return ['Make the heading bolder', `Add a second ${unit} that matches`, `Check this ${unit} for faults`];
}

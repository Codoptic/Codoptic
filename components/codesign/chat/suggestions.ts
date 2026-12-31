/**
 * Three things a person might ask the design chat, chosen for what is open: the selection when there is one, otherwise the
 * board. On a board with nothing on it, the three are starts that fit the board's kind, with the words left open ("…") for the
 * person to finish in the box. Short, plain, in the words the person would use. Pure, so the choice is tested without a page.
 */
import type { ChatScope } from './props';

/** Starts for an empty board, by the board's kind. Each ends in "…" so the person finishes the sentence. */
const STARTS: Record<string, string[]> = {
  screen: ['Design a sign-in screen for…', 'Design a home screen for…', 'Design a settings screen for…'],
  slide: ['Design a title slide about…', 'Design a slide that explains…', 'Design a closing slide that asks for…'],
  document: ['Write a one-page brief on…', 'Draft a short report on…', 'Lay out a page with a summary of…'],
  poster: ['Design a poster for…', 'Design an event poster for…', 'Design a poster that announces…'],
  social: ['Design a post announcing…', 'Design a square post about…', 'Design a post that shares…'],
  free: ['Sketch a layout for…', 'Lay out a page about…', 'Design a board for…'],
};

/** Whether a suggestion only fills the box for the person to finish, rather than being sent. */
export function fillsBox(text: string): boolean {
  return text.endsWith('…');
}

export function suggestionsFor(scope: ChatScope): string[] {
  if (scope.selectedId) return ['Make this bolder', 'Match this to the rest of the board', 'Check this for faults'];
  if (scope.boardEmpty) return STARTS[scope.boardKind ?? 'free'] ?? STARTS.free!;
  const unit = scope.kind && /screen/i.test(scope.kind) ? 'screen' : 'board';
  return ['Make the heading bolder', `Add a second ${unit} that matches`, `Check this ${unit} for faults`];
}

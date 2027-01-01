import { personsPart } from '@/lib/code-space/clarificationAnswers';
import type { Said } from './changeAsked';

/**
 * What was said, for the judge. A wake or another run's message carries other people's words (a comment on a pull request), so it is
 * left out: it is not the person asking for a change.
 */
export function saidOf(messages: ReadonlyArray<{ role: string; content: string }>): Said[] {
  return messages.flatMap((item): Said[] => {
    if (item.role === 'assistant') return [{ role: 'assistant', content: item.content }];
    const own = item.role === 'user' ? personsPart(item.content) : undefined;
    return own === undefined ? [] : [{ role: 'user', content: own }];
  });
}

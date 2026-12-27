import { describe, expect, it } from 'vitest';
import { answersSaid, formatClarificationAnswers } from '@/lib/code-space/clarificationAnswers';
import { withToday } from '../today';

describe('what the agent and the person are told', () => {
  it('gives the date last, so what comes before it stays cached', () => {
    const text = withToday('Contract.', new Date(2026, 11, 7, 9));
    expect(text.startsWith('Contract.\n\nToday is Monday')).toBe(true);
    expect(text).toContain('(2026-12-07)');
  });

  it('shows answers as plain words, and nothing for an ordinary request', () => {
    const answers = formatClarificationAnswers([{ id: 'a', question: 'Which store?', choices: ['Redis'] }, { id: 'b', question: 'Which tone?', choices: ['Warm'] }], { a: ['Redis'], b: [] });
    expect(answersSaid([{ role: 'user', content: 'Build it' }, { role: 'user', content: answers }])).toBe('Which store?\nRedis\n\nWhich tone?\nYou decide');
    expect(answersSaid([{ role: 'user', content: 'Build it' }])).toBeUndefined();
  });
});

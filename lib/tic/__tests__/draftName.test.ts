import { describe, expect, it } from 'vitest';
import { nameFromSentence, templateDraft } from '@/lib/tic/agents/draft';

describe('a name from the sentence when the model gives none', () => {
  it('drops the when and the trailing comma', () => {
    const name = nameFromSentence('every Monday at 9 am, look at my open tasks and email Sam Lee about any that are overdue');
    expect(name).not.toMatch(/,$/);
    expect(name.toLowerCase()).not.toMatch(/^(every|monday|at)/);
    expect(name.split(' ').length).toBeLessThanOrEqual(4);
    expect(name.charAt(0)).toBe(name.charAt(0).toUpperCase());
  });

  it('keeps the first four words of a plain sentence', () => {
    expect(nameFromSentence('Invoice chaser for late bills.')).toBe('Invoice chaser for late');
  });

  it('is what the template draft uses', () => {
    const draft = templateDraft('every Friday, tell me which invoices are late');
    expect(draft.agent.name).not.toMatch(/,/);
    expect(draft.agent.name.toLowerCase()).not.toMatch(/^every/);
  });
});

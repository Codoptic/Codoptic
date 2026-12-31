import { describe, expect, it } from 'vitest';
import { checkDocument } from '../check';
import { forgiveDocument } from '../forgiving';
import { validateDocument } from '../model';

function checked(text: string) {
  const valid = validateDocument(forgiveDocument({ kind: 'report', title: 'Letter', theme: 'plain', pages: [{ title: 'Letter', blocks: [{ type: 'text', text }] }] }));
  if (!valid.ok) throw new Error(valid.errors.join('; '));
  return checkDocument(valid.document);
}

describe('placeholder text', () => {
  it.each(['Dear [Name],', 'Amount: [insert amount]', 'Contact <your email>', 'Date: XX/XX/2027'])('flags %s', (text) => {
    expect(checked(text).findings.some((f) => f.check === 'placeholder')).toBe(true);
  });

  it('does not flag a bracket used for a real aside', () => {
    expect(checked('The rain tank (funded in May) is ready.').findings.some((f) => f.check === 'placeholder')).toBe(false);
  });
});

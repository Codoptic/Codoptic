/** A change in words keeps what the person already had: the examples are not lost when the model leaves them out. */
import { describe, expect, it } from 'vitest';
import { reviseAgent } from '../agents/draft';
import { blankAgent } from '../agents/agentFile';

describe('changing an agent in words', () => {
  const current = blankAgent({
    name: 'Morning digest', purpose: 'Gives me a list each morning.', instructions: '1. Read the calendar.\n2. List it.',
    starts: ['daily 07:00'], examples: [{ input: 'Two meetings', expected: 'A list with the meetings' }],
  });

  it('keeps the examples when the answer leaves them out', async () => {
    const answer = JSON.stringify({ name: 'Morning digest', purpose: 'Gives me a list each morning.', instructions: '1. Read the calendar.\n2. List it in order.', tools: [], starts: ['daily 07:00'], sends_to: [], sends_per_day: 0 });
    const revised = await reviseAgent(current, 'list it in order', [], async () => answer);
    expect('error' in revised).toBe(false);
    if ('error' in revised) return;
    expect(revised.agent.examples).toEqual([{ input: 'Two meetings', expected: 'A list with the meetings' }]);
    expect(revised.agent.instructions).toMatch(/in order/);
  });

  it('takes new examples when the answer gives them', async () => {
    const answer = JSON.stringify({ name: 'Morning digest', purpose: 'p', instructions: 'i', tools: [], starts: ['daily 07:00'], sends_to: [], sends_per_day: 0, examples: [{ input: 'Nothing today', expected: 'Nothing to report' }] });
    const revised = await reviseAgent(current, 'say nothing on quiet days', [], async () => answer);
    if ('error' in revised) throw new Error(revised.error);
    expect(revised.agent.examples).toEqual([{ input: 'Nothing today', expected: 'Nothing to report' }]);
  });
});

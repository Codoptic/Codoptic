import { describe, expect, it } from 'vitest';
import { WAITING } from '../loop';

describe('the words shown when something waits for a yes', () => {
  it('speak to the person, and carry no instruction for the model', () => {
    expect(WAITING).toMatch(/yes/);
    expect(WAITING).not.toMatch(/\bdo not\b|finish your reply|call it again|under your reply|they see/i);
  });
});

import { agreementWhy } from '../policy';

describe('the reason shown for an email agreement', () => {
  it('does not repeat the people, count or date of the first line, and says what is new', () => {
    const why = agreementWhy({ people: ['priya@example.com'], daily: 2, days: 30 });
    expect(why).not.toMatch(/\d{4}|January|until|priya@example\.com/);
    expect(why).toMatch(/asks you again/);
    expect(why).not.toMatch(/someone else access/);
  });
});

import { draftChoices } from '../tools/agents';
import { blankAgent } from '../agents/agentFile';

describe('the choices under a drafted agent', () => {
  it('offers agreeing to send only when the agent can send', () => {
    const quiet = blankAgent({ name: 'A', purpose: 'p', instructions: 'i' });
    expect(draftChoices(quiet).options).toEqual(['Try it', 'Change something', 'Resume']);
    const sending = blankAgent({ name: 'A', purpose: 'p', instructions: 'i', sendsTo: ['priya@example.com'], limits: { minutes: 15, steps: 30, sendsPerDay: 1 } });
    expect(draftChoices(sending).options).toEqual(['Try it', 'Change something', 'Agree who it may email', 'Resume']);
  });
});

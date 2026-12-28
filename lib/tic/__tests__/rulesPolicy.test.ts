// @vitest-environment node
/** The person's rules inside decide(): what they can tighten, and what an allow rule may and may not lift. */
import { describe, expect, it } from 'vitest';
import { decide, type Action, type ThreadFacts } from '../policy';
import type { PolicyRule } from '../types';

const clean: ThreadFacts = { private: false, untrusted: false };
const send: Action = { tool: 'send_mail', kind: 'send', input: { to: 'pat@example.com' }, target: 'pat@example.com' };
const rule = (scope: PolicyRule['scope'], effect: PolicyRule['effect']): PolicyRule => ({ id: `r_${effect}`, scope, effect, createdAt: 0 });

describe('rules that the person writes', () => {
  it('with no rule, a send asks as before', () => {
    expect(decide(send, clean, [], []).verdict).toBe('ask');
  });

  it('a never rule refuses at once, and no question is asked', () => {
    const verdict = decide(send, clean, [], [rule({ tool: 'send_mail' }, 'never')]);
    expect(verdict.verdict).toBe('refuse');
  });

  it('a never rule for a kind refuses any tool of that kind', () => {
    const other: Action = { tool: 'reply_text', kind: 'send', input: {} };
    expect(decide(other, clean, [], [rule({ kind: 'send' }, 'never')]).verdict).toBe('refuse');
  });

  it('an ask rule turns a free change into a question', () => {
    const change: Action = { tool: 'edit_note', kind: 'change', input: {} };
    expect(decide(change, clean, [], []).verdict).toBe('allow');
    expect(decide(change, clean, [], [rule({ kind: 'change' }, 'ask')]).verdict).toBe('ask');
  });

  it('an allow rule lifts a send in a conversation with no outside words and no private data', () => {
    expect(decide(send, clean, [], [rule({ tool: 'send_mail' }, 'allow')]).verdict).toBe('allow');
    expect(decide(send, clean, [], [rule({ kind: 'send' }, 'allow')]).verdict).toBe('allow');
  });

  it('an allow rule does not lift a send after outside words', () => {
    const verdict = decide(send, { private: false, untrusted: true }, [], [rule({ tool: 'send_mail' }, 'allow')]);
    expect(verdict.verdict).toBe('ask');
  });

  it('an allow rule does not lift a send while private data is in the conversation', () => {
    const verdict = decide(send, { private: true, untrusted: false }, [], [rule({ tool: 'send_mail' }, 'allow')]);
    expect(verdict.verdict).toBe('ask');
  });

  it('an allow rule never lifts a once action', () => {
    const once: Action = { ...send, once: true };
    expect(decide(once, clean, [], [rule({ tool: 'send_mail' }, 'allow')]).verdict).toBe('ask');
  });

  it('an allow rule cannot pass a built-in refusal', () => {
    const money: Action = { tool: 'transfer', kind: 'never', input: {} };
    expect(decide(money, clean, [], [rule({ tool: 'transfer' }, 'allow')]).verdict).toBe('refuse');
  });

  it('an allow rule for a kind cannot lift a reach that the conversation has made private', () => {
    const reach: Action = { tool: 'open_page', kind: 'reach', input: {}, target: 'https://example.com/x' };
    expect(decide(reach, { private: true, untrusted: false }, [], [rule({ kind: 'reach' }, 'allow')]).verdict).toBe('ask');
  });

  it('a rule for the tool itself beats a rule for its kind', () => {
    const policy = [rule({ kind: 'send' }, 'ask'), rule({ tool: 'send_mail' }, 'allow')];
    expect(decide(send, clean, [], policy).verdict).toBe('allow');
    expect(decide({ ...send, tool: 'reply_text' }, clean, [], policy).verdict).toBe('ask');
  });

  it('a standing approval from the person still counts as before', () => {
    const verdict = decide(send, clean, [{ tool: 'send_mail', target: 'pat@example.com', createdAt: 0 }], []);
    expect(verdict.verdict).toBe('allow');
  });
});

describe('purchases', () => {
  it('are asked about even with an allow rule for them', () => {
    const rules = [{ id: 'r', scope: { kind: 'buy' as const }, effect: 'allow' as const, createdAt: 1 }];
    expect(decide({ tool: 'pay', kind: 'buy', input: {} }, { private: false, untrusted: false }, [], rules).verdict).toBe('ask');
  });
});

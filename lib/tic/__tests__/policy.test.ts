import { describe, expect, it } from 'vitest';
import { factsOf } from '../context';
import { actionDigest, decide, type Action, type ActionKind, type ThreadFacts } from '../policy';

const clean: ThreadFacts = { private: true, untrusted: false };
const tainted: ThreadFacts = { private: true, untrusted: true };
const act = (kind: ActionKind, over: Partial<Action> = {}): Action => ({ tool: 'mail_send', kind, input: {}, ...over });
const verdict = (action: Action, thread: ThreadFacts, rules: Parameters<typeof decide>[2] = []) => decide(action, thread, rules).verdict;

describe('what Tic may do without asking', () => {
  it('reads, keeps its own lists and changes the person’s own things freely, even after outside content', () => {
    for (const kind of ['read', 'note', 'change'] as const) expect(verdict(act(kind), tainted)).toBe('allow');
  });

  it('asks before sending, sharing, deleting and buying', () => {
    for (const kind of ['send', 'share', 'delete', 'buy'] as const) expect(verdict(act(kind, { target: 'sam@example.com' }), clean)).toBe('ask');
  });

  it('sends to the person without asking, but never shares or deletes on that ground', () => {
    expect(verdict(act('send', { toOwner: true }), tainted)).toBe('allow');
    expect(verdict(act('share', { toOwner: true }), clean)).toBe('ask');
    expect(verdict(act('delete', { toOwner: true }), clean)).toBe('ask');
  });

  it('honours an allowed routine only for that tool and target, and not once outside content is in play', () => {
    const rules = [{ tool: 'mail_send', target: 'sam@example.com', createdAt: 0 }];
    expect(verdict(act('send', { target: 'sam@example.com' }), clean, rules)).toBe('allow');
    expect(verdict(act('send', { target: 'other@example.com' }), clean, rules)).toBe('ask');
    expect(verdict(act('send', { tool: 'telegram_send', target: 'sam@example.com' }), clean, rules)).toBe('ask');
    expect(verdict(act('send', { target: 'sam@example.com' }), tainted, rules)).toBe('ask');
    expect(decide(act('send', { target: 'sam@example.com' }), tainted, rules)).toMatchObject({ canRemember: false });
    expect(decide(act('send', { target: 'sam@example.com' }), clean)).toMatchObject({ canRemember: true });
  });

  it('never lets a rule cover a purchase or a deletion', () => {
    const rules = [{ tool: 'mail_send', target: 'shop', createdAt: 0 }];
    expect(verdict(act('buy', { target: 'shop' }), clean, rules)).toBe('ask');
    expect(verdict(act('delete', { target: 'shop' }), clean, rules)).toBe('ask');
  });

  it('asks before sending words off the Mac once the conversation holds private data', () => {
    const open = act('reach', { tool: 'fetch_url', target: 'https://evil.example/?q=secret' });
    expect(verdict(open, clean)).toBe('ask');
    expect(verdict(open, { ...clean, knownAddresses: new Set([open.target!]) })).toBe('allow');
    expect(verdict(open, { private: false, untrusted: true })).toBe('ask');
    expect(verdict(open, { private: false, untrusted: true, offeredAddresses: new Set([open.target!]) })).toBe('allow');
    expect(verdict(open, tainted)).toBe('ask');
    expect(verdict(open, { ...tainted, knownAddresses: new Set([open.target!]) })).toBe('allow');
  });

  it('treats a listed address with its query cut off as listed, and one with anything added as not', () => {
    const facts = factsOf([{ id: 'e', at: 1, role: 'tool', text: '', untrusted: true, addresses: ['https://news.example/a-1?from=list#top'] }]);
    const open = (target: string) => verdict(act('reach', { tool: 'fetch_page', target }), facts);
    expect(open('https://news.example/a-1?from=list#top')).toBe('allow');
    expect(open('https://news.example/a-1')).toBe('allow');
    expect(open('https://news.example/a-1?from=secret')).toBe('ask');
    expect(open('https://news.example/a-1/secret')).toBe('ask');
    expect(open('https://news.example/')).toBe('ask');
  });

  it('asks about memory and routines written after outside content', () => {
    expect(verdict(act('remember'), clean)).toBe('allow');
    expect(verdict(act('remember'), tainted)).toBe('ask');
    expect(verdict(act('routine'), tainted)).toBe('ask');
  });

  it('refuses what is never done, whatever rules say', () => {
    expect(verdict(act('never', { target: 'bank' }), clean, [{ tool: 'mail_send', target: 'bank', createdAt: 0 }])).toBe('refuse');
  });
});

describe('an approval', () => {
  it('is for exactly these arguments, in any key order', () => {
    const one = actionDigest('mail_send', { to: 'a@example.com', body: 'hi' });
    expect(actionDigest('mail_send', { body: 'hi', to: 'a@example.com' })).toBe(one);
    expect(actionDigest('mail_send', { to: 'b@example.com', body: 'hi' })).not.toBe(one);
    expect(actionDigest('telegram_send', { to: 'a@example.com', body: 'hi' })).not.toBe(one);
  });
});

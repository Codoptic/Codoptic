import { beforeEach, describe, expect, it } from 'vitest';
import { REPLY_CODE_MS, isAutomatic, isFromOwner, openReplyCode, openReplyCodes, peekReplyCode, readAction, replyText, resetReplyCodes, senderAddress, takeReplyCode } from '../replies';

const account = { user: 'alerts@gmail.com', imapHost: 'imap.gmail.com' };
const owner = 'me@example.com';
const mail = (headers: string, labels?: Set<string>) => ({ headers, text: '', labels });
const passed = 'Authentication-Results: mx.google.com; dkim=pass header.i=@example.com; spf=pass; dmarc=pass (p=NONE) header.from=example.com';

describe('who a reply is from', () => {
  it('accepts mail the receiving server confirmed', () => {
    expect(isFromOwner(mail(`${passed}\r\nFrom: "Me" <Me@Example.com>\r\n`), owner, account)).toBe(true);
  });

  it.each([
    ['no check at all', `From: me@example.com`],
    ['a failed check', `Authentication-Results: mx.google.com; dmarc=fail header.from=example.com\r\nFrom: me@example.com`],
    ['a check added by the sender', `Authentication-Results: mail.evil.test; dmarc=pass header.from=example.com\r\nFrom: me@example.com`],
    ['a server name that only ends the same', `Authentication-Results: notgoogle.com; dmarc=pass header.from=example.com\r\nFrom: me@example.com`],
    ['a trusted name below the newest stamp', `Authentication-Results: other-relay.test; dmarc=fail header.from=example.com\r\n${passed}\r\nFrom: me@example.com`],
    ['a pass for another domain', `Authentication-Results: mx.google.com; dmarc=pass header.from=evil.test\r\nFrom: me@example.com`],
    ['the words in a comment', `Authentication-Results: mx.google.com; spf=fail reason="dmarc=pass header.from=example.com"\r\nFrom: me@example.com`],
    ['the address only in the name', `${passed}\r\nFrom: "me@example.com" <x@evil.test>`],
    ['two senders', `${passed}\r\nFrom: me@example.com, x@evil.test`],
    ['two From lines', `${passed}\r\nFrom: me@example.com\r\nFrom: x@evil.test`],
    ['someone else', `${passed}\r\nFrom: you@example.com`],
  ])('refuses %s', (_, headers) => {
    expect(isFromOwner(mail(headers), owner, account)).toBe(false);
  });

  it('reads the first check only, as the server puts its own on top', () => {
    const headers = `Authentication-Results: mx.google.com; dmarc=fail header.from=example.com\r\n${passed}\r\nFrom: me@example.com`;
    expect(isFromOwner(mail(headers), owner, account)).toBe(false);
  });

  it('accepts a person who writes from the alert mailbox itself only when it is in Sent', () => {
    const headers = 'From: alerts@gmail.com';
    expect(isFromOwner(mail(headers, new Set(['\\Sent'])), 'alerts@gmail.com', account)).toBe(true);
    expect(isFromOwner(mail(headers, new Set(['\\Inbox'])), 'alerts@gmail.com', account)).toBe(false);
    expect(isFromOwner(mail('From: x@evil.test', new Set(['\\Sent'])), 'alerts@gmail.com', account)).toBe(false);
  });

  it('reads an address with folded and quoted names', () => {
    expect(senderAddress('"A, B <fake@x.test>" <real@x.test>')).toBe('real@x.test');
    expect(senderAddress('<a@x.test> <b@x.test>')).toBeNull();
  });
});

describe('what a reply says', () => {
  const quote = '\n\nOn Fri, 25 Dec 2026 at 10:00, Codoptic <alerts@gmail.com> wrote:\n> Codoptic needs you\n> APPROVE   let it do this once';
  it.each([
    ['APPROVE', 'approve'], ['approve.', 'approve'], ['Decline', 'decline'], ['stop!', 'stop'],
    ['Approve\n\nSent from my iPhone', 'approve'], ['APPROVE\n\nGet Outlook for iOS', 'approve'], ['APPROVE\n\n-- \nLiam', 'approve'],
  ])('%j is %s', (text, type) => {
    expect(readAction(replyText(text + quote)).type).toBe(type);
    expect(readAction(replyText(text)).type).toBe(type);
  });

  it('never reads an approval out of a longer reply', () => {
    expect(readAction(replyText('Approve, but not the second file' + quote))).toEqual({ type: 'instruct', text: 'Approve, but not the second file' });
    expect(readAction(replyText('APPROVE\nbut use the other folder' + quote)).type).toBe('unclear');
    expect(readAction(replyText("Don't approve" + quote)).type).toBe('instruct');
  });

  it('takes nothing from the quoted alert', () => {
    expect(readAction(replyText(quote)).type).toBe('empty');
    expect(readAction(replyText('')).type).toBe('empty');
  });

  it('drops an attribution wrapped onto two lines, and Outlook’s header block', () => {
    expect(replyText('STOP\nOn Fri, 25 Dec 2026 at 10:00, Codoptic <alerts@gmail.com>\nwrote:\n> x')).toBe('STOP');
    expect(replyText('STOP\n\n________________________________\nFrom: Codoptic\nSubject: x')).toBe('STOP');
    expect(replyText('STOP\n\nFrom: Codoptic <a@b.c>\nSent: today\nTo: me\nSubject: Codoptic needs you: p [Codoptic AAAA-BBBB]\n\nCodoptic needs you')).toBe('STOP');
  });

  it('keeps an instruction whole', () => {
    expect(replyText('Use these:\n- tabs\n- no semicolons' + quote)).toBe('Use these:\n- tabs\n- no semicolons');
  });
});

it('ignores holiday notices and its own alerts', () => {
  expect(isAutomatic('Auto-Submitted: auto-replied')).toBe(true);
  expect(isAutomatic('X-Codoptic-Alert: 1')).toBe(true);
  expect(isAutomatic('Precedence: bulk')).toBe(true);
  expect(isAutomatic('Auto-Submitted: no\r\nSubject: Re: x')).toBe(false);
});

describe('one-time codes', () => {
  beforeEach(resetReplyCodes);
  it('works once, for 24 hours', () => {
    const code = openReplyCode({ kind: 'run', runId: 'r' }, 1_000);
    expect(code).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
    expect(peekReplyCode(code, 1_001)?.runId).toBe('r');
    expect(takeReplyCode(code, 1_001)?.runId).toBe('r');
    expect(takeReplyCode(code, 1_002)).toBeNull();
    const late = openReplyCode({ kind: 'run', runId: 'r' }, 1_000);
    expect(takeReplyCode(late, 1_000 + REPLY_CODE_MS)).toBeNull();
    expect(openReplyCodes(1_000 + REPLY_CODE_MS)).toEqual([]);
  });
});

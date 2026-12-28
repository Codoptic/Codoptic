import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import type { ImapFlow } from 'imapflow';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ReplyWatcher, type Reply } from '../mailbox';
import { openReplyCode, resetReplyCodes, takeReplyCode } from '../replies';
import type { MailAccount } from '../settings';

interface Stored { uid: number; subject: string; headers: string; text: string }

class FakeMailbox extends EventEmitter {
  usable = true;
  searches: string[] = [];
  opened: number[] = [];
  constructor(readonly mail: Stored[]) { super(); }
  mailboxOpen = async () => ({});
  search = async ({ subject }: { subject: string }) => { this.searches.push(subject); return this.mail.filter((item) => item.subject.includes(subject)).map((item) => item.uid); };
  fetchAll = async (uids: number[]) => this.mail.filter((item) => uids.includes(item.uid)).map((item) => ({ uid: item.uid, headers: Buffer.from(item.headers), bodyStructure: { type: 'multipart/alternative', childNodes: [{ part: '1', type: 'text/plain' }, { part: '2', type: 'text/html' }] } }));
  download = async (uid: string) => { this.opened.push(Number(uid)); return { content: Readable.from([Buffer.from(this.mail.find((item) => item.uid === Number(uid))!.text)]) }; };
  close = () => { this.usable = false; };
}

const account: MailAccount = { host: 'smtp.gmail.com', port: 465, user: 'alerts@gmail.com', password: 'x', imapHost: 'imap.gmail.com', imapPort: 993 };
const good = 'Authentication-Results: mx.google.com; dmarc=pass header.from=example.com\r\nFrom: me@example.com\r\n';
let watcher: ReplyWatcher;
const start = (box: FakeMailbox, replies: Reply[], connect = vi.fn(async () => box as unknown as ImapFlow)) => {
  watcher = new ReplyWatcher({ account: async () => ({ account, owner: 'me@example.com' }), onReply: async (reply) => { replies.push(reply); takeReplyCode(reply.code); }, connect });
  return connect;
};

beforeEach(resetReplyCodes);
afterEach(() => watcher.stop());

it('does not sign in when nothing waits for an answer', async () => {
  const connect = start(new FakeMailbox([]), []);
  await watcher.wake();
  expect(connect).not.toHaveBeenCalled();
});

it('opens only the mail that carries its own code, and stops watching once it is answered', async () => {
  const code = openReplyCode({ kind: 'run', runId: 'r' });
  const box = new FakeMailbox([
    { uid: 1, subject: 'Your bank statement', headers: good, text: 'private' },
    { uid: 2, subject: `Codoptic needs you [Codoptic ${code}]`, headers: 'X-Codoptic-Alert: 1\r\nFrom: alerts@gmail.com', text: 'the alert' },
    { uid: 3, subject: `Automatic reply: [Codoptic ${code}]`, headers: `${good}Auto-Submitted: auto-replied\r\n`, text: 'I am away' },
    { uid: 4, subject: `Re: [Codoptic ${code}]`, headers: good, text: 'APPROVE\r\n\r\nOn Fri, Codoptic <alerts@gmail.com> wrote:\r\n> x' },
  ]);
  const replies: Reply[] = [];
  start(box, replies);
  await watcher.wake();
  expect(replies).toEqual([{ code, text: 'APPROVE' }]);
  expect(box.opened).toEqual([4]);
  expect(box.searches).toEqual([code]);
  expect(box.usable).toBe(false);
});

// A forward is the owner showing the alert to someone, Tic for one. What it quotes must never act on the request.
it.each([
  ['Gmail', 'Fwd:', '---------- Forwarded message ---------\r\nFrom: Codoptic <alerts@gmail.com>\r\nSubject: May the agent do this? [Codoptic X]\r\n\r\nAPPROVE'],
  ['Gmail with words over it', 'Fwd:', 'APPROVE\r\n\r\n---------- Forwarded message ---------\r\nFrom: Codoptic <alerts@gmail.com>\r\nSubject: [Codoptic X]'],
  ['Apple Mail', 'Fwd:', 'Begin forwarded message:\r\n\r\n> From: Codoptic <alerts@gmail.com>\r\n> APPROVE'],
  ['Outlook', 'FW:', '________________________________\r\nFrom: Codoptic <alerts@gmail.com>\r\nSubject: [Codoptic X]\r\n\r\nAPPROVE'],
  ['an encoded subject', '=?UTF-8?Q?Fwd:?=', 'what is this?'],
])('never acts on a forwarded alert (%s)', async (_, prefix, text) => {
  const code = openReplyCode({ kind: 'run', runId: 'r', toolCallId: 'c' });
  const box = new FakeMailbox([{ uid: 5, subject: `${prefix} May the agent do this? [Codoptic ${code}]`, headers: `${good}Subject: ${prefix} May the agent do this?\r\n [Codoptic ${code}]\r\n`, text }]);
  const replies: Reply[] = [];
  start(box, replies);
  await watcher.wake();
  expect(replies).toEqual([]);
  expect(box.opened).toEqual([]);
});

it('does not open a forged reply, and reports it once', async () => {
  const code = openReplyCode({ kind: 'run', runId: 'r' });
  const box = new FakeMailbox([{ uid: 9, subject: `Re: [Codoptic ${code}]`, headers: 'From: me@example.com', text: 'APPROVE' }]);
  const replies: Reply[] = [];
  watcher = new ReplyWatcher({ account: async () => ({ account, owner: 'me@example.com' }), onReply: async (reply) => void replies.push(reply), connect: async () => box as unknown as ImapFlow });
  await watcher.wake();
  await watcher.wake();
  expect(replies).toEqual([{ code, text: null }]);
  expect(box.opened).toEqual([]);
});

it('says why replies cannot be read, without the server’s own words, and tries again', async () => {
  openReplyCode({ kind: 'run', runId: 'r' });
  const connect = start(new FakeMailbox([]), [], vi.fn(async () => { throw Object.assign(new Error('NO alerts@gmail.com bad password'), { authenticationFailed: true }); }));
  await watcher.wake();
  expect(watcher.problem).toMatch(/refused the sign-in/);
  expect(watcher.problem).not.toContain('alerts@gmail.com');
  await watcher.wake();
  expect(connect).toHaveBeenCalledTimes(2);
});

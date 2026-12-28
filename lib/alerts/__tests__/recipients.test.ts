import { Readable } from 'node:stream';
import type { ImapFlow } from 'imapflow';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReplyWatcher, type Reply } from '../mailbox';
import { answersAlert, openReplyCode, parseHeaders, resetReplyCodes, takeReplyCode } from '../replies';
import { AlertSettingsSchema, MAX_ALERT_ADDRESSES, alertAddresses, mailAccount, type MailAccount } from '../settings';

const sent: Array<{ account: unknown; message: { from: { address: string }; to: string[] } }> = [];
vi.mock('nodemailer', () => ({
  createTransport: (account: unknown) => ({
    sendMail: async (message: { from: { address: string }; to: string[] }) => {
      sent.push({ account, message });
      return { response: '250 OK' };
    },
    close: () => {},
  }),
}));

const settingsTo = (to: string) => AlertSettingsSchema.parse({ email: { enabled: true, to } });
const agentEnv = { TIC_EMAIL_ADDRESS: 'agent@gmail.com', TIC_EMAIL_APP_PASSWORD: 'abcd efgh ijkl mnop' };
const smtpEnv = { SMTP_HOST: 'smtp.example.com', SMTP_USER: 'other@example.com', SMTP_PASSWORD: 'pw' };

describe('several alert addresses', () => {
  it('splits on commas, semicolons and spaces, and lists each once whatever its case', () => {
    expect(alertAddresses(' a@x.com, B@x.com;\nc@x.com A@X.com ,')).toEqual(['a@x.com', 'B@x.com', 'c@x.com']);
    expect(alertAddresses('')).toEqual([]);
  });

  it('keeps them as one tidy line, and still reads a single address', () => {
    expect(settingsTo('a@x.com;b@x.com').email.to).toBe('a@x.com, b@x.com');
    expect(settingsTo('a@x.com').email.to).toBe('a@x.com');
    expect(settingsTo(' , ').email.to).toBe('');
  });

  it('refuses one bad address among good ones, and more than the limit', () => {
    expect(() => settingsTo('a@x.com, not-an-address')).toThrow(/separated by commas/);
    const many = Array.from({ length: MAX_ALERT_ADDRESSES + 1 }, (_, i) => `p${i}@x.com`);
    expect(() => settingsTo(many.join(','))).toThrow();
    expect(alertAddresses(settingsTo(many.slice(1).join(',')).email.to)).toHaveLength(MAX_ALERT_ADDRESSES);
  });
});

describe('the mailbox alerts are sent from', () => {
  it('is Codoptic’s own Gmail box before any other mail server', () => {
    expect(mailAccount(settingsTo('a@x.com'), {}, { ...smtpEnv, ...agentEnv })).toMatchObject({ host: 'smtp.gmail.com', user: 'agent@gmail.com', password: 'abcdefghijklmnop', imapHost: 'imap.gmail.com' });
  });

  it('falls back to the SMTP values without that box, or when it is not a Gmail one', () => {
    expect(mailAccount(settingsTo('a@x.com'), {}, smtpEnv)?.user).toBe('other@example.com');
    expect(mailAccount(settingsTo('a@x.com'), {}, { ...smtpEnv, ...agentEnv, TIC_EMAIL_ADDRESS: 'agent@example.org' })?.user).toBe('other@example.com');
  });

  it('gives way to a mailbox typed in Settings', () => {
    const own = AlertSettingsSchema.parse({ email: { to: 'a@x.com', server: { host: 'smtp.mine.test', user: 'me@mine.test' } } });
    expect(mailAccount(own, { smtpPassword: 'pw' }, agentEnv)?.user).toBe('me@mine.test');
  });
});

describe('sending', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    sent.length = 0;
  });

  it('writes to every address in one message from Codoptic’s box', async () => {
    for (const [key, value] of Object.entries(agentEnv)) vi.stubEnv(key, value);
    const { sendEmail } = await import('../channels');
    await sendEmail(settingsTo('a@x.com, b@x.com'), {}, { subject: 'Test', text: 'Hello' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.message.to).toEqual(['a@x.com', 'b@x.com']);
    expect(sent[0]!.message.from.address).toBe('agent@gmail.com');
  });
});

describe('answers from any listed address', () => {
  let watcher: ReplyWatcher | null = null;
  afterEach(() => watcher?.stop());

  const account: MailAccount = { host: 'smtp.gmail.com', port: 465, user: 'agent@gmail.com', password: 'x', imapHost: 'imap.gmail.com', imapPort: 993 };
  const answerFrom = async (address: string): Promise<Reply[]> => {
    resetReplyCodes();
    openReplyCode({ kind: 'run', runId: 'r' });
    const headers = `Authentication-Results: mx.google.com; dmarc=pass header.from=${address.split('@')[1]}\r\nFrom: ${address}\r\n`;
    const box = {
      usable: true,
      on: () => {},
      mailboxOpen: async () => ({}),
      search: async () => [1],
      fetchAll: async () => [{ uid: 1, headers: Buffer.from(headers), bodyStructure: { type: 'text/plain' } }],
      download: async () => ({ content: Readable.from([Buffer.from('APPROVE')]) }),
      close: () => {},
    };
    const replies: Reply[] = [];
    watcher = new ReplyWatcher({
      account: async () => ({ account, owner: 'first@one.test, second@two.test' }),
      onReply: async (reply) => {
        replies.push(reply);
        takeReplyCode(reply.code);
      },
      connect: async () => box as unknown as ImapFlow,
    });
    await watcher.wake();
    watcher.stop();
    return replies;
  };

  it.each(['first@one.test', 'second@two.test'])('reads the answer of %s', async (address) => {
    expect((await answerFrom(address))[0]?.text).toBe('APPROVE');
  });

  it('does not read one from an address that is not listed', async () => {
    expect((await answerFrom('third@three.test'))[0]?.text).toBeNull();
  });
});

describe('telling an answer to an alert from other mail', () => {
  const code = 'AB12-CD34-EF56-GH78';
  const subject = (value: string) => answersAlert(parseHeaders(`Subject: ${value}\r\n`));

  it('knows the code in a plain, folded or encoded subject', () => {
    expect(subject(`Re: Codoptic needs you: app [Codoptic ${code}]`)).toBe(true);
    expect(subject(`Re: Codoptic needs you: a long project name\r\n [Codoptic ${code}]`)).toBe(true);
    expect(subject(`=?UTF-8?B?${Buffer.from(`Re: café [Codoptic ${code}]`).toString('base64')}?=`)).toBe(true);
    expect(subject(`=?UTF-8?Q?Re:_caf=C3=A9_=5BCodoptic_${code}=5D?=`)).toBe(true);
  });

  it('leaves ordinary mail alone', () => {
    expect(subject('Re: your Codoptic question')).toBe(false);
    expect(subject('[Codoptic] weekly notes')).toBe(false);
    expect(answersAlert(parseHeaders(`From: [Codoptic ${code}] <a@x.test>\r\n`))).toBe(false);
  });
});

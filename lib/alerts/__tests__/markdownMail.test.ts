import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const server = vi.hoisted(() => ({ sent: [] as Array<{ subject: string; text: string; html?: string; messageId?: string; headers: Record<string, string> }> }));
vi.mock('nodemailer', () => ({
  createTransport: () => ({
    sendMail: async (message: { subject: string; text: string; headers: Record<string, string> }) => (server.sent.push(message), { response: '250 OK' }),
    close: () => {},
  }),
}));

import { sendEmail } from '../channels';
import { mailMessage, type AlertMessage } from '../message';
import { ALERT_HEADER, answersAlert, isAutomatic, parseHeaders, readAction, REPLY_MARKER, replyText, withoutAlertCode } from '../replies';
import { AlertSettingsSchema } from '../settings';

const CODE = 'AB12-CD34-EF56-GH78';
const reply = { code: CODE, address: 'box@example.com' };
const message: AlertMessage = {
  headline: 'The run finished',
  project: 'demo',
  task: 'Fix `parse()` in **core**',
  body: '## Done\n\nI changed **two** files:\n\n- `a.ts`\n- [b](https://x.test/b)\n\n```ts\nconst a = "<x>";\n```',
  detail: 'rm **/*.log  # `keep`',
  choices: [{ label: 'Keep `both`', description: 'the **safe** one', say: '1', tone: 'plain' }],
  otherwise: 'Nothing is lost if you wait.',
  urgent: true,
};

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'alert-markdown-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  vi.stubEnv('TIC_EMAIL_ADDRESS', '');
  for (const [name, value] of Object.entries({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'box@example.com', SMTP_PASSWORD: 'x' })) vi.stubEnv(name, value);
  server.sent.length = 0;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('the Markdown of an alert email', () => {
  it('draws the run’s words, and keeps the request exactly as it would run', () => {
    const { html, text } = mailMessage(message, reply);
    expect(html).toContain('<strong>two</strong>');
    expect(html).toContain('<a href="https://x.test/b">b</a>');
    expect(html).toContain('const a = &#34;&#60;x&#62;&#34;;');
    expect(html).toContain('rm **/*.log  # `keep`');
    expect(html).not.toMatch(/## Done|\*\*two\*\*|\*\*core\*\*|\*\*safe\*\*|`a\.ts`|`both`|`parse\(\)`|```/);
    expect(text).toContain('I changed two files:');
    expect(text).toContain('b (https://x.test/b)');
    expect(text).toContain('rm **/*.log  # `keep`');
    expect(text).toContain('demo: Fix parse() in core');
    expect(text).toContain('Keep both');
    expect(text).not.toMatch(/## Done|\*\*two|`a\.ts`|```/);
  });

  it('removes secrets before drawing', () => {
    const secret = 'sk-abcdefghijklmnopqrstuvwxyz123456';
    const { html, text } = mailMessage({ ...message, body: `Key: **${secret}** and \`${secret}\`` }, reply);
    expect(html + text).not.toContain(secret);
  });

  it('draws a message that was given as words only, such as a confirmation', async () => {
    await sendEmail(AlertSettingsSchema.parse({ email: { enabled: true, to: 'a@x.com' } }), {}, { subject: 'Codoptic: Your instruction was sent to the run', text: 'Your **instruction** was sent to `run`.' });
    expect(server.sent[0]!).toMatchObject({ subject: 'Codoptic: Your instruction was sent to the run', text: 'Your instruction was sent to run.', headers: { [ALERT_HEADER]: '1' } });
    expect(server.sent[0]!.html).toContain('<strong>instruction</strong>');
    expect(server.sent[0]!.messageId).toMatch(/^<codoptic-alert\./);
  });
});

describe('replies to a formatted alert', () => {
  it('keeps the subject, the code and the marker', async () => {
    const mail = mailMessage(message, reply);
    expect(mail.subject).toBe(`The run finished: demo [Codoptic ${CODE}]`);
    expect(mail.text.endsWith(`----- ${REPLY_MARKER} -----`)).toBe(true);
    expect(mail.html).toContain(`----- ${REPLY_MARKER} -----`);
    expect(mail.html).toContain(`mailto:box%40example.com?subject=${encodeURIComponent(`Re: ${mail.subject}`)}&#38;body=1`);
    await sendEmail(AlertSettingsSchema.parse({ email: { enabled: true, to: 'a@x.com' } }), {}, mail);
    const sent = server.sent[0]!;
    expect(sent.html).toBe(mail.html);
    expect(answersAlert(parseHeaders(`Subject: Re: ${sent.subject}\r\nIn-Reply-To: ${sent.messageId}`))).toBe(true);
    expect(isAutomatic(`${ALERT_HEADER}: ${sent.headers[ALERT_HEADER]}`)).toBe(true);
    expect(withoutAlertCode(`Re: ${sent.subject}`)).toBe('Re: The run finished: demo');
  });

  it.each([
    ['a mail program that quotes with >', (text: string) => `APPROVE\n\nOn Tue, 29 Dec 2026, Codoptic <box@example.com> wrote:\n${text.split('\n').map((line) => `> ${line}`).join('\n')}`],
    ['one that pastes the message under a header block', (text: string) => `APPROVE\n\nFrom: Codoptic <box@example.com>\nSent: Tuesday\nSubject: x [Codoptic ${CODE}]\n\n${text}`],
    ['one that cuts at the marker', (text: string) => `APPROVE\n----- ${REPLY_MARKER} -----\n${text}`],
  ])('reads only the person’s words from %s', (_, quoted) => {
    const own = replyText(quoted(mailMessage(message, reply).text));
    expect(own).toBe('APPROVE');
    expect(readAction(own)).toEqual({ type: 'approve' });
  });
});

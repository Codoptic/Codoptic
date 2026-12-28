import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The mail server, faked: what was handed to it, and which addresses it turns away. */
const server = vi.hoisted(() => ({ sent: [] as Array<{ subject: string; messageId?: string }>, rejected: [] as string[] }));
vi.mock('nodemailer', () => ({
  createTransport: () => ({
    sendMail: async (message: { subject: string; messageId?: string }) => {
      server.sent.push(message);
      return { response: '250 OK', rejected: server.rejected };
    },
    close: () => {},
  }),
}));
vi.mock('../mailbox', () => ({ ReplyWatcher: class { problem = null; wake = async () => {}; stop = () => {}; } }));

import { sendEmail } from '../channels';
import { mailMessage } from '../message';
import { answersAlert, parseHeaders, resetReplyCodes } from '../replies';
import { testFailure } from '../saveChoices';
import { readSent } from '../sentLog';
import { sendTestAlert } from '../service';
import { AlertSettingsSchema, saveAlertSettings } from '../settings';

const settings = (to = 'a@x.com, b@x.com') => AlertSettingsSchema.parse({ email: { enabled: true, to } });

let dir = '';
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'alert-mail-'));
  vi.stubEnv('CODOPTIC_STATE_DIR', dir);
  vi.stubEnv('TIC_EMAIL_ADDRESS', '');
  for (const [name, value] of Object.entries({ SMTP_HOST: 'smtp.example.com', SMTP_USER: 'box@example.com', SMTP_PASSWORD: 'x' })) vi.stubEnv(name, value);
  server.sent.length = 0;
  server.rejected = [];
  resetReplyCodes();
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('the Message-ID of an alert email', () => {
  it('marks every alert as one, each with its own', async () => {
    await sendEmail(settings(), {}, { subject: 'Codoptic: The request was approved, once', text: 'The request was approved, once.' });
    await sendEmail(settings(), {}, { subject: 'A token budget is used up: Budgets', text: 'x' });
    const [first, second] = server.sent.map((mail) => mail.messageId);
    expect(first).toMatch(/^<codoptic-alert\.[0-9a-f]{24}@example\.com>$/);
    expect(second).toMatch(/^<codoptic-alert\.[0-9a-f]{24}@example\.com>$/);
    expect(second).not.toBe(first);
  });

  it('is still well formed when the mail user name is not an address', async () => {
    vi.stubEnv('SMTP_USER', 'apikey');
    await sendEmail(settings(), {}, { subject: 'Test', text: 'x' });
    expect(server.sent[0]!.messageId).toMatch(/^<codoptic-alert\.[0-9a-f]{24}@codoptic\.invalid>$/);
  });
});

describe('addresses the mail server refuses', () => {
  it('does not fail the send, and names them first in Recently sent', async () => {
    server.rejected = ['b@x.com'];
    await expect(sendEmail(settings(), {}, { subject: 'Test', text: 'x' })).resolves.toEqual(['b@x.com']);
    expect((await readSent())[0]).toMatchObject({ ok: true, answer: expect.stringMatching(/^Refused: b@x\.com\. .*250 OK/) });
  });

  it('says so in the test-send result', async () => {
    await saveAlertSettings(settings());
    server.rejected = ['b@x.com'];
    const said = await sendTestAlert('email');
    expect(said).toContain('Sent to a@x.com.');
    expect(said).toContain('The mail server refused b@x.com.');
    expect(said).toContain('Reply to it to check that answers work.');
  });

  it('says nothing about refusals when there are none', async () => {
    await saveAlertSettings(settings());
    expect(await sendTestAlert('email')).toBe('Sent to a@x.com, b@x.com. Reply to it to check that answers work.');
    expect((await readSent())[0]!.answer).toBe('The mail server took it: 250 OK');
  });

  it('names them when every address is refused, which nodemailer reports as an error', () => {
    const error = Object.assign(new Error("Can't send mail - all recipients were rejected: 550 no"), { code: 'EENVELOPE', rejected: ['a@x.com', 'b@x.com'] });
    expect(testFailure(error)).toBe('The mail server refused a@x.com, b@x.com. Nothing was sent.');
  });
});

describe('a very long project name', () => {
  const code = 'AB12-CD34-EF56-GH78';

  it('is cut before the code, never through it', async () => {
    const mail = mailMessage({ headline: 'May the agent do this?', project: 'p'.repeat(255), task: 't', choices: [], urgent: true }, { code, address: 'box@example.com' });
    await sendEmail(settings(), {}, mail);
    const { subject } = server.sent[0]!;
    expect(subject).toHaveLength(200);
    expect(subject.endsWith(` [Codoptic ${code}]`)).toBe(true);
    expect(answersAlert(parseHeaders(`Subject: Re: ${subject}\r\n`))).toBe(true);
  });

  it('still cuts a long subject that has no code at 200', async () => {
    await sendEmail(settings(), {}, { subject: 'x'.repeat(250), text: 'x' });
    expect(server.sent[0]!.subject).toBe('x'.repeat(200));
  });
});

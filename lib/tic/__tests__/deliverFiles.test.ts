/** Files go to the channel the request came from: sent, too large, outside Tic's folder, and failing. Every channel is a fake. */
import { mkdtemp, mkdir, rm, truncate, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deliverFiles } from '../deliverFiles';

const fakes = vi.hoisted(() => ({
  telegramSend: vi.fn(async (..._args: unknown[]) => true),
  telegramWords: vi.fn(async (..._args: unknown[]) => true),
  slackSend: vi.fn(async (..._args: unknown[]) => true),
  slackWords: vi.fn(async (..._args: unknown[]) => true),
  whatsappSend: vi.fn(async (..._args: unknown[]) => true),
  whatsappWords: vi.fn(async (..._args: unknown[]) => true),
  emailSend: vi.fn(async (..._args: unknown[]) => true),
  emailWords: vi.fn(async (..._args: unknown[]) => true),
}));
vi.mock('../channels/telegram', () => ({ sendFileToOwner: fakes.telegramSend, sendToOwner: fakes.telegramWords }));
vi.mock('../channels/slack', () => ({ sendFileToOwnerSlack: fakes.slackSend, sendSlackToOwner: fakes.slackWords }));
vi.mock('../channels/whatsapp', () => ({ sendFileToOwnerWhatsApp: fakes.whatsappSend, sendWhatsAppToOwner: fakes.whatsappWords }));
vi.mock('../channels/email', () => ({ sendFileToOwnerEmail: fakes.emailSend, sendEmailToOwner: fakes.emailWords }));

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let folder: string;
let outside: string;

beforeEach(async () => {
  folder = await mkdtemp(path.join(os.tmpdir(), 'tic-deliver-'));
  outside = await mkdtemp(path.join(os.tmpdir(), 'tic-deliver-out-'));
  await mkdir(path.join(folder, 'images'));
  Object.values(fakes).forEach((fake) => fake.mockClear());
  Object.values(fakes).forEach((fake) => fake.mockImplementation(async (..._args: unknown[]) => true));
});
afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
  await rm(outside, { recursive: true, force: true });
});

const CHANNELS = [
  { via: 'telegram', send: () => fakes.telegramSend, words: () => fakes.telegramWords, name: 'Telegram' },
  { via: 'slack', send: () => fakes.slackSend, words: () => fakes.slackWords, name: 'Slack' },
  { via: 'whatsapp', send: () => fakes.whatsappSend, words: () => fakes.whatsappWords, name: 'WhatsApp' },
  { via: 'email', send: () => fakes.emailSend, words: () => fakes.emailWords, name: 'email' },
] as const;

describe.each(CHANNELS)('delivering a file to $via', ({ via, send, words, name }) => {
  it('sends a file that is inside the folder, and says nothing', async () => {
    await writeFile(path.join(folder, 'images', 'fox-1.png'), PNG);
    await deliverFiles('tic_1', via, [{ path: path.join(folder, 'images', 'fox-1.png'), mime: 'image/png', name: 'fox-1.png' }], folder);
    expect(send()).toHaveBeenCalledTimes(1);
    expect(words()).not.toHaveBeenCalled();
  });

  it('says in words, and does not send, a file that is too large for the channel', async () => {
    const big = path.join(folder, 'images', 'huge.png');
    await writeFile(big, PNG);
    await truncate(big, 21 * 1024 * 1024);
    await deliverFiles('tic_1', via, [{ path: big, mime: 'image/png', name: 'huge.png' }], folder);
    expect(send()).not.toHaveBeenCalled();
    expect(words()).toHaveBeenCalledTimes(1);
  });

  it('refuses a file outside the folder: nothing is sent, and the person is told in words', async () => {
    const secret = path.join(outside, 'secret.png');
    await writeFile(secret, PNG);
    await deliverFiles('tic_1', via, [{ path: secret, mime: 'image/png', name: 'secret.png' }], folder);
    expect(send()).not.toHaveBeenCalled();
    expect(words()).toHaveBeenCalledTimes(1);
  });

  it('says where the file is kept when the channel fails to send it', async () => {
    await writeFile(path.join(folder, 'images', 'fox-2.png'), PNG);
    send().mockImplementation(async () => false);
    await deliverFiles('tic_1', via, [{ path: path.join(folder, 'images', 'fox-2.png'), mime: 'image/png', name: 'fox-2.png' }], folder);
    expect(send()).toHaveBeenCalledTimes(1);
    expect(words()).toHaveBeenCalledTimes(1);
    // The words are the last argument: the email sender also takes a subject before them.
    const said = String((words().mock.calls[0] as unknown[]).at(-1));
    expect(said).toContain(`could not be sent to ${name}`);
    expect(said).toContain('images/fox-2.png');
  });
});

describe('a document with its first-page picture', () => {
  it('sends the document only: the picture of page 1 is not a file of its own', async () => {
    await writeFile(path.join(folder, 'plan.pdf'), '%PDF-1.4 x');
    await writeFile(path.join(folder, 'plan.pdf page 1.png'), PNG);
    await deliverFiles('tic_1', 'telegram', [
      { path: path.join(folder, 'plan.pdf'), mime: 'application/pdf', name: 'plan.pdf' },
      { path: path.join(folder, 'plan.pdf page 1.png'), mime: 'image/png', name: 'plan.pdf page 1.png' },
    ], folder);
    expect(fakes.telegramSend).toHaveBeenCalledTimes(1);
    expect(fakes.telegramSend.mock.calls[0]?.[1]).toMatchObject({ file: { name: 'plan.pdf' } });
  });
});

describe('a channel that is not one of the four', () => {
  it('does nothing', async () => {
    await writeFile(path.join(folder, 'images', 'fox-3.png'), PNG);
    await deliverFiles('tic_1', 'mac', [{ path: path.join(folder, 'images', 'fox-3.png'), mime: 'image/png', name: 'fox-3.png' }], folder);
    Object.values(fakes).forEach((fake) => expect(fake).not.toHaveBeenCalled());
  });
});

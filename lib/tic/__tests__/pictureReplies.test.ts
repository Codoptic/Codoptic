// @vitest-environment node
/** A reply to a picture Tic sent in a chat is about that picture. Without a reply, the last picture sent there within a day is. */
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pictureForReply, recordSentPicture, replyContext } from '../pictureReplies';

const TIC = 'tic_replies';
const DAY = 24 * 60 * 60 * 1000;
const sent = (chat: string, messageId: string, file: string, at: number) => ({ channel: 'telegram', chat, messageId, path: `images/${file}`, name: file, at });
let stateDir: string;
let previous: string | undefined;

beforeEach(async () => {
  previous = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-replies-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});

afterEach(async () => {
  if (previous === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previous;
  await rm(stateDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('pictures sent to a chat', () => {
  it('finds the picture that a reply points at, by the message id it was sent as', async () => {
    const now = Date.now();
    await recordSentPicture(TIC, sent('4242', '77', 'fox.png', now - 1000));
    await recordSentPicture(TIC, sent('4242', '78', 'owl.png', now));
    const found = await pictureForReply(TIC, 'telegram', '4242', '77', now);
    expect(found?.path).toBe('images/fox.png');
  });

  it('without a reply, uses the last picture sent to that chat within a day', async () => {
    const now = Date.now();
    await recordSentPicture(TIC, sent('4242', '77', 'fox.png', now - 60_000));
    await recordSentPicture(TIC, sent('4242', '78', 'owl.png', now - 30_000));
    expect((await pictureForReply(TIC, 'telegram', '4242', undefined, now))?.path).toBe('images/owl.png');
  });

  it('after a day, a picture is no longer the one a message without a reply means', async () => {
    const now = Date.now();
    await recordSentPicture(TIC, sent('4242', '77', 'fox.png', now - DAY - 1000));
    expect(await pictureForReply(TIC, 'telegram', '4242', undefined, now)).toBeUndefined();
  });

  it('never uses a picture sent to another chat', async () => {
    const now = Date.now();
    await recordSentPicture(TIC, sent('9999', '77', 'fox.png', now));
    expect(await pictureForReply(TIC, 'telegram', '4242', undefined, now)).toBeUndefined();
    expect(await pictureForReply(TIC, 'telegram', '4242', '77', now)).toBeUndefined();
  });

  it('tells Tic which picture the words are about, as a line before them', () => {
    const line = replyContext({ path: 'images/fox.png', name: 'fox.png' }, true);
    expect(line).toContain('images/fox.png');
    expect(line).toContain('replying to');
  });
});

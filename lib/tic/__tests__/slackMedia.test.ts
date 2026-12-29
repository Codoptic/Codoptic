// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { takeFiles, type SlackFile } from '../channels/slackMedia';

const TOKEN = 'xoxb-fake-bot-token-for-tests-only';
const OGG_OR_WEBM = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(64, 3)]);
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const GENERIC = 'Slack would not send that file. Send it again.';
const FORWARDED = 'I don’t listen to voice clips that came inside a shared message';

let stateDir: string;
let previousStateDir: string | undefined;

beforeEach(async () => {
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-slackmedia-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});

afterEach(async () => {
  if (previousStateDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousStateDir;
  await rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const fileFetch = (bytes: Buffer, status = 200) => vi.fn(async () => new Response(new Uint8Array(bytes), { status, headers: { 'content-type': 'application/octet-stream' } })) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

describe('files from Slack', () => {
  it('sends the token only to a Slack file host and never to any other address', async () => {
    const fetchFn = fileFetch(PNG);
    const file: SlackFile = { name: 'a.png', mimetype: 'image/png', size: PNG.length, url_private_download: 'https://evil.example.com/a.png' };
    const outcome = await takeFiles(TOKEN, [file], '', { ticId: 'tic_test', untrusted: false, fetch: fetchFn });
    expect(outcome).toEqual({ kind: 'reply', text: GENERIC });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuses a redirect rather than following it with the token', async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example.com/x' } })) as unknown as typeof fetch;
    const file: SlackFile = { name: 'a.png', mimetype: 'image/png', url_private_download: 'https://files.slack.com/files-pri/T1-F1/a.png' };
    const outcome = await takeFiles(TOKEN, [file], '', { ticId: 'tic_test', untrusted: false, fetch: fetchFn });
    expect(outcome).toEqual({ kind: 'reply', text: GENERIC });
    expect((fetchFn as unknown as ReturnType<typeof vi.fn>).mock.calls[0]![1]).toMatchObject({ redirect: 'manual', headers: { authorization: `Bearer ${TOKEN}` } });
  });

  it('does not listen to a voice clip that came inside a shared message', async () => {
    const transcribe = vi.fn(async () => ({ text: 'secret words' }));
    const file: SlackFile = { name: 'clip.webm', mimetype: 'audio/webm', url_private_download: 'https://files.slack.com/v.webm' };
    const outcome = await takeFiles(TOKEN, [file], '', { ticId: 'tic_test', untrusted: true, fetch: fileFetch(OGG_OR_WEBM), transcribe });
    expect(outcome).toEqual({ kind: 'reply', text: expect.stringContaining(FORWARDED) });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it('turns the paired person’s own voice clip into words', async () => {
    const transcribe = vi.fn(async () => ({ text: 'book lunch tomorrow' }));
    const file: SlackFile = { name: 'clip.webm', mimetype: 'audio/webm', url_private_download: 'https://files.slack.com/v.webm' };
    const outcome = await takeFiles(TOKEN, [file], '', { ticId: 'tic_test', untrusted: false, fetch: fileFetch(OGG_OR_WEBM), transcribe });
    expect(outcome).toEqual({ kind: 'message', text: 'book lunch tomorrow', facts: {} });
    expect(transcribe).toHaveBeenCalledWith({ bytes: expect.any(Buffer), mime: 'audio/webm' });
  });

  it('says plainly when speech to text is not answering, without showing its error', async () => {
    const transcribe = vi.fn(async () => { throw new Error('key sk-secret-123 refused'); });
    const file: SlackFile = { name: 'clip.webm', mimetype: 'audio/webm', url_private_download: 'https://files.slack.com/v.webm' };
    const outcome = await takeFiles(TOKEN, [file], '', { ticId: 'tic_test', untrusted: false, fetch: fileFetch(OGG_OR_WEBM), transcribe });
    expect(outcome.kind).toBe('reply');
    expect(JSON.stringify(outcome)).not.toContain('sk-secret');
  });

  it('a message with no files is left to the text path', async () => {
    expect(await takeFiles(TOKEN, [], 'hi', { ticId: 'tic_test', untrusted: false, fetch: fileFetch(PNG) })).toEqual({ kind: 'none' });
  });
});

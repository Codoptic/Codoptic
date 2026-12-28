import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { takeMedia, type MediaDeps, type MediaMessage } from '../channels/telegramMedia';
import { TIC_FILE_BYTES_MAX } from '@/components/tic/attachFormat';

const TOKEN = '123456789:AAFakeTokenForTestsOnly_abcdefghijklmnop';
const TIC = 'tic_test';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const OGG = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(64, 7)]);
const GENERIC = 'Telegram would not send that file. Send it again.';

let stateDir: string;
let previousStateDir: string | undefined;

beforeEach(async () => {
  previousStateDir = process.env.CODOPTIC_STATE_DIR;
  stateDir = await mkdtemp(path.join(os.tmpdir(), 'tic-tgmedia-'));
  process.env.CODOPTIC_STATE_DIR = stateDir;
});

afterEach(async () => {
  if (previousStateDir === undefined) delete process.env.CODOPTIC_STATE_DIR;
  else process.env.CODOPTIC_STATE_DIR = previousStateDir;
  await rm(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

interface FakeOptions {
  bytes: Buffer;
  filePath?: string;
  /** file_size in Telegram's getFile answer. Defaults to the real length. */
  reportedSize?: number;
  /** Stream the file without a content length, so only the reader can count it. */
  hideLength?: boolean;
  /** Makes the network fail with an error that carries the address, as a real one can. */
  failWith?: Error;
}

/** A fake Telegram file server. Records every address asked for; the download never touches disk. */
function fakeFiles(options: FakeOptions) {
  const calls: Array<{ url: string; body?: Record<string, unknown> }> = [];
  const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
    const address = String(url);
    calls.push({ url: address, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (options.failWith) throw options.failWith;
    if (address.includes('/getFile')) {
      return new Response(JSON.stringify({
        ok: true,
        result: { file_id: 'x', file_path: options.filePath ?? 'documents/file_1.dat', file_size: options.reportedSize ?? options.bytes.length },
      }));
    }
    const body = options.hideLength ? new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(options.bytes)); controller.close(); } }) : new Uint8Array(options.bytes);
    return new Response(body);
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

function deps(over: Partial<Omit<MediaDeps, 'fetch'>> & { fetchFn: typeof fetch }): MediaDeps {
  const { fetchFn, ...rest } = over;
  return {
    ticId: TIC,
    fetch: fetchFn,
    describe: async () => 'a red bicycle',
    transcribe: async () => ({ text: 'book a table for two' }),
    ...rest,
  };
}

describe('pictures and documents', () => {
  it('reads the largest photo, describes it, and holds it as outside information', async () => {
    const { fetchFn, calls } = fakeFiles({ bytes: PNG, filePath: 'photos/file_9.jpg' });
    const message: MediaMessage = {
      caption: 'what is this',
      photo: [
        { file_id: 'small', width: 90, height: 90, file_size: 300 },
        { file_id: 'big', width: 800, height: 800, file_size: PNG.length },
      ],
    };
    const out = await takeMedia(TOKEN, message, false, deps({ fetchFn }));
    expect(out.kind).toBe('message');
    if (out.kind !== 'message') return;
    expect(out.text.startsWith('what is this')).toBe(true);
    expect(out.text).toContain('--- Picture 1: photo.jpg (picture, 1 KB) ---');
    expect(out.text).toContain('a red bicycle');
    expect(out.facts).toEqual({ private: true, untrusted: true });
    expect(calls[0]?.body).toEqual({ file_id: 'big' });
  });

  it('reads a text document into the message under its file block', async () => {
    const { fetchFn } = fakeFiles({ bytes: Buffer.from('buy milk\n') });
    const out = await takeMedia(TOKEN, { document: { file_id: 'd', file_name: 'notes.txt', file_size: 9 } }, false, deps({ fetchFn }));
    expect(out.kind).toBe('message');
    if (out.kind !== 'message') return;
    expect(out.text).toContain('--- File 1: notes.txt (text, 1 KB) ---');
    expect(out.text).toContain('buy milk');
    expect(out.facts).toEqual({ private: true, untrusted: true });
  });

  it('marks a forwarded document as outside information even with no caption', async () => {
    const { fetchFn } = fakeFiles({ bytes: Buffer.from('hello there') });
    const out = await takeMedia(TOKEN, { document: { file_id: 'd', file_name: 'a.txt' } }, true, deps({ fetchFn }));
    expect(out.kind === 'message' && out.facts).toEqual({ private: true, untrusted: true });
  });

  it('refuses a document over 4 MB before any request is made', async () => {
    const { fetchFn, calls } = fakeFiles({ bytes: Buffer.alloc(8) });
    const out = await takeMedia(TOKEN, { document: { file_id: 'd', file_name: 'big.txt', file_size: TIC_FILE_BYTES_MAX + 1 } }, false, deps({ fetchFn }));
    expect(out).toEqual({ kind: 'reply', text: 'big.txt is over 4 MB, so it is not attached.' });
    expect(calls).toHaveLength(0);
  });

  it('checks the size Telegram reports for the file before it downloads', async () => {
    const { fetchFn, calls } = fakeFiles({ bytes: Buffer.alloc(8), reportedSize: TIC_FILE_BYTES_MAX + 1 });
    const out = await takeMedia(TOKEN, { document: { file_id: 'd', file_name: 'big.txt' } }, false, deps({ fetchFn }));
    expect(out).toEqual({ kind: 'reply', text: 'big.txt is over 4 MB, so it is not attached.' });
    expect(calls).toHaveLength(1);
  });

  it('stops a download that grows past the cap, though Telegram reported no size', async () => {
    const { fetchFn } = fakeFiles({ bytes: Buffer.alloc(TIC_FILE_BYTES_MAX + 10, 65), hideLength: true });
    const out = await takeMedia(TOKEN, { document: { file_id: 'd', file_name: 'big.txt' } }, false, deps({ fetchFn }));
    expect(out).toEqual({ kind: 'reply', text: 'big.txt is over 4 MB, so it is not attached.' });
  });

  it('refuses a file path that climbs out of Telegram folder, and asks for nothing else', async () => {
    const { fetchFn, calls } = fakeFiles({ bytes: Buffer.from('x'), filePath: '../../secret.txt' });
    const out = await takeMedia(TOKEN, { document: { file_id: 'd', file_name: 'a.txt' } }, false, deps({ fetchFn }));
    expect(out).toEqual({ kind: 'reply', text: GENERIC });
    expect(calls).toHaveLength(1);
  });

  it('refuses a file that is neither a picture, text nor PDF, by its bytes', async () => {
    const { fetchFn } = fakeFiles({ bytes: Buffer.from([0x4d, 0x5a, 0x00, 0x00, 0x01]) });
    const out = await takeMedia(TOKEN, { document: { file_id: 'd', file_name: 'tool.exe' } }, false, deps({ fetchFn }));
    expect(out.kind).toBe('reply');
    if (out.kind === 'reply') expect(out.text).toMatch(/^Only pictures \(PNG, JPEG, WebP or GIF\)/);
  });
});

describe('voice notes', () => {
  it('turns the owner speech into words and treats them as the message', async () => {
    const { fetchFn } = fakeFiles({ bytes: OGG, filePath: 'voice/file_4.oga' });
    let seen: { mime: string; length: number } | undefined;
    const out = await takeMedia(TOKEN, { voice: { file_id: 'v', file_size: OGG.length } }, false, deps({
      fetchFn,
      transcribe: async (recording) => {
        seen = { mime: recording.mime, length: recording.bytes.length };
        return { text: '  book a table for two  ' };
      },
    }));
    expect(seen).toEqual({ mime: 'audio/ogg', length: OGG.length });
    expect(out).toEqual({ kind: 'message', text: 'book a table for two', facts: {} });
  });

  it('never sends a forwarded voice note to the speech service', async () => {
    const { fetchFn } = fakeFiles({ bytes: OGG });
    let heard = 0;
    const out = await takeMedia(TOKEN, { voice: { file_id: 'v' } }, true, deps({ fetchFn, transcribe: async () => { heard += 1; return { text: 'book a table' }; } }));
    expect(out).toMatchObject({ kind: 'reply' });
    expect(heard).toBe(0);
  });

  it('says so when speech to text is not set up, without showing its message', async () => {
    const { fetchFn } = fakeFiles({ bytes: OGG });
    const out = await takeMedia(TOKEN, { voice: { file_id: 'v' } }, false, deps({
      fetchFn,
      transcribe: async () => { throw new Error('No speech service is set up. Add a FreeRouter key.'); },
    }));
    expect(out.kind).toBe('reply');
    if (out.kind !== 'reply') return;
    expect(out.text).toContain('not set up');
    expect(out.text).not.toContain('FreeRouter');
  });

  it('says so when no words are heard', async () => {
    const { fetchFn } = fakeFiles({ bytes: OGG });
    const out = await takeMedia(TOKEN, { voice: { file_id: 'v' } }, false, deps({ fetchFn, transcribe: async () => ({ text: '   ' }) }));
    expect(out).toEqual({ kind: 'reply', text: 'I could not hear any words in that voice note. Send it again, or type it.' });
  });

  it('refuses a voice note whose bytes are not Ogg', async () => {
    const { fetchFn } = fakeFiles({ bytes: Buffer.from('RIFF0000WAVE') });
    let called = false;
    const out = await takeMedia(TOKEN, { voice: { file_id: 'v' } }, false, deps({ fetchFn, transcribe: async () => { called = true; return { text: 'x' }; } }));
    expect(out.kind === 'reply' && out.text).toContain('could not be read');
    expect(called).toBe(false);
  });

  it('refuses a voice note over the speech limit before downloading it', async () => {
    const { fetchFn, calls } = fakeFiles({ bytes: OGG });
    const out = await takeMedia(TOKEN, { voice: { file_id: 'v', file_size: 50 * 1024 * 1024 } }, false, deps({ fetchFn }));
    expect(out.kind === 'reply' && out.text).toContain('too long');
    expect(calls).toHaveLength(0);
  });
});

describe('the token', () => {
  it('never appears in a reply, even when the network error carries the address', async () => {
    const { fetchFn } = fakeFiles({ bytes: OGG, failWith: new TypeError(`fetch failed: https://api.telegram.org/file/bot${TOKEN}/photos/x.jpg`) });
    const out = await takeMedia(TOKEN, { photo: [{ file_id: 'p', width: 1, height: 1 }] }, false, deps({ fetchFn }));
    expect(JSON.stringify(out)).not.toContain(TOKEN);
    expect(out).toEqual({ kind: 'reply', text: GENERIC });
  });
});

describe('messages without media', () => {
  it('returns none for a plain text message and makes no request', async () => {
    const { fetchFn, calls } = fakeFiles({ bytes: OGG });
    expect(await takeMedia(TOKEN, {}, false, deps({ fetchFn }))).toEqual({ kind: 'none' });
    expect(calls).toHaveLength(0);
  });
});

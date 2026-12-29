/**
 * Photos, documents and voice notes sent to Tic's Telegram bot. The bytes are fetched here, checked by size before the
 * download and again while it streams, and checked by their bytes after it. Nothing is written to disk: Telegram's file
 * path is only ever part of a download address, never a local path. Pictures and files go through attachments'
 * composeMessage, so they are read on this Mac and held as outside information, exactly as from the phone. A voice note
 * from the owner is their speech and is turned into words by the speech service; a forwarded one is outside information.
 * The bot token is only ever in a request address, and no error here carries it.
 */
import { attachedFacts, composeMessage, type Describe } from '../attachments';
import { transcribe as speechToText, MAX_AUDIO_BYTES, type Recording } from '@/lib/agent/freerouter/transcribe';
import { TIC_FILE_BYTES_MAX, TIC_PICTURE_BYTES_MAX } from '@/components/tic/attachFormat';
import { safeName } from '@/lib/remote/attachments';

const API = 'https://api.telegram.org';
const DOWNLOAD_MS = 60_000;
const SPEECH_MS = 45_000;
/** Telegram's own file paths look like photos/file_3.jpg. Anything else is refused before a request is made. */
const FILE_PATH = /^[A-Za-z0-9_./-]{1,300}$/;
const OGG = Buffer.from('OggS');

const GENERIC_FETCH = 'Telegram would not send that file. Send it again.';
const NO_SPEECH = 'Tic could not turn that voice note into words. Speech to text is not set up or is not answering. Type the message, or try again later.';
const NOT_HEARD = 'Tic could not hear any words in that voice note. Send it again, or type it.';
const NOT_OGG = 'Tic could not read that voice note. Send it again.';
const LONG_VOICE = 'That voice note is too long to read. Send a shorter one.';
const FORWARDED_VOICE = 'I don’t listen to forwarded voice notes, because it is someone else’s voice. Tell me what it said, or record your own.';

export interface FileRef { file_id: string; file_size?: number; file_name?: string }
export interface PhotoSize extends FileRef { width?: number; height?: number }
/** The parts of a Telegram message this module reads. */
export interface MediaMessage { caption?: string; photo?: PhotoSize[]; document?: FileRef; voice?: FileRef }

export type Transcriber = (recording: Recording) => Promise<{ text: string }>;

export interface MediaDeps {
  ticId: string;
  fetch: typeof fetch;
  /** Reads a picture on this Mac. Left out in production, so the local model is used. */
  describe?: Describe;
  /** Speech to text. Left out in production, so Codoptic's speech service is used. */
  transcribe?: Transcriber;
}

export type MediaOutcome =
  | { kind: 'none' }
  | { kind: 'reply'; text: string }
  | { kind: 'message'; text: string; facts: { private?: boolean; untrusted?: boolean } };

type Download = { ok: true; bytes: Buffer } | { ok: false; why: string };

/** Raised inside the download when the file is bigger than its cap. The message is ours, never Telegram's. */
class TooLarge extends Error {}

/** Reads a message's photo, document or voice note. A message with none of them is 'none' and is handled as text. */
export async function takeMedia(token: string, message: MediaMessage, forwarded: boolean, deps: MediaDeps): Promise<MediaOutcome> {
  if (message.voice) return voiceNote(token, message.voice, forwarded, deps);
  if (message.photo?.length) {
    const largest = message.photo.reduce((best, size) => ((size.width ?? 0) * (size.height ?? 0) >= (best.width ?? 0) * (best.height ?? 0) ? size : best));
    return file(token, largest, 'photo.jpg', TIC_PICTURE_BYTES_MAX, 'The picture is too large. Shrink it and send it again.', message.caption, forwarded, deps);
  }
  if (message.document) {
    const name = message.document.file_name ? safeName(message.document.file_name) : 'document';
    return file(token, message.document, name, TIC_FILE_BYTES_MAX, `${name} is over 4 MB, so it is not attached.`, message.caption, forwarded, deps);
  }
  return { kind: 'none' };
}

async function file(token: string, ref: FileRef, name: string, cap: number, tooBig: string, caption: string | undefined, forwarded: boolean, deps: MediaDeps): Promise<MediaOutcome> {
  const fetched = await download(token, ref, cap, tooBig, deps.fetch);
  if (!fetched.ok) return { kind: 'reply', text: fetched.why };
  try {
    const composed = await composeMessage(deps.ticId, (caption ?? '').trim(), [{ name, data: fetched.bytes.toString('base64') }], { via: 'telegram', describe: deps.describe });
    return { kind: 'message', text: composed.text, facts: { ...attachedFacts(composed.text), ...(forwarded ? { untrusted: true } : {}) } };
  } catch (error) {
    // Attachments' own refusals are written for the person; anything else gets a plain line.
    return { kind: 'reply', text: error instanceof Error && error.message ? error.message : 'That file could not be read.' };
  }
}

async function voiceNote(token: string, ref: FileRef, forwarded: boolean, deps: MediaDeps): Promise<MediaOutcome> {
  // A forwarded recording is someone else's private speech: only the owner's own voice goes to the speech service.
  if (forwarded) return { kind: 'reply', text: FORWARDED_VOICE };
  const fetched = await download(token, ref, MAX_AUDIO_BYTES, LONG_VOICE, deps.fetch);
  if (!fetched.ok) return { kind: 'reply', text: fetched.why };
  if (!fetched.bytes.subarray(0, OGG.length).equals(OGG)) return { kind: 'reply', text: NOT_OGG };
  let words: string;
  try {
    const heard = await (deps.transcribe ?? speechToText)({ bytes: fetched.bytes, mime: 'audio/ogg' });
    words = heard.text.trim();
  } catch {
    // The service's own message is not shown: it may name a key or an address.
    return { kind: 'reply', text: NO_SPEECH };
  }
  if (!words) return { kind: 'reply', text: NOT_HEARD };
  // The owner's own speech: their words, the same as a typed message.
  return { kind: 'message', text: words, facts: {} };
}

/** Checks the size from Telegram's own numbers, then fetches the file and stops reading once it passes the cap. */
async function download(token: string, ref: FileRef, cap: number, tooBig: string, fetchFn: typeof fetch): Promise<Download> {
  if (ref.file_size !== undefined && ref.file_size > cap) return { ok: false, why: tooBig };
  try {
    const info = await fetchFn(`${API}/bot${token}/getFile`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ file_id: ref.file_id }),
      signal: AbortSignal.timeout(DOWNLOAD_MS),
    });
    const json = (await info.json()) as { ok?: boolean; result?: { file_path?: string; file_size?: number } };
    const remote = json.ok ? json.result?.file_path : undefined;
    if (!remote || !FILE_PATH.test(remote) || remote.split('/').includes('..')) return { ok: false, why: GENERIC_FETCH };
    if (json.result?.file_size !== undefined && json.result.file_size > cap) return { ok: false, why: tooBig };
    const res = await fetchFn(`${API}/file/bot${token}/${remote}`, { signal: AbortSignal.timeout(DOWNLOAD_MS) });
    if (!res.ok || !res.body) return { ok: false, why: GENERIC_FETCH };
    return { ok: true, bytes: await readCapped(res, cap) };
  } catch (error) {
    if (error instanceof TooLarge) return { ok: false, why: tooBig };
    // The error may carry the address, and the address carries the token: it is replaced here.
    return { ok: false, why: GENERIC_FETCH };
  }
}

async function readCapped(res: Response, cap: number): Promise<Buffer> {
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > cap) throw new TooLarge();
  const reader = res.body!.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
      throw new TooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

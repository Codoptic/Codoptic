/**
 * Files and voice clips sent to Tic on Slack. The bytes are fetched with the bot token, checked by size before the download and
 * again while it streams, and never written to disk. The token is only sent to Slack's own file hosts, and a redirect is refused
 * so it is never forwarded. Pictures and documents go through attachments' composeMessage, held as outside information exactly
 * as from the phone or Telegram. A voice clip from the paired person is their speech and goes to the speech service; a clip
 * that came inside a shared or forwarded message is someone else's voice and is not listened to.
 */
import { attachedFacts, composeMessage, type Describe } from '../attachments';
import { transcribe as speechToText, MAX_AUDIO_BYTES, type Recording } from '@/lib/agent/freerouter/transcribe';
import { TIC_FILE_BYTES_MAX, TIC_PICTURE_BYTES_MAX } from '@/components/tic/attachFormat';
import { safeName } from '@/lib/remote/attachments';

const DOWNLOAD_MS = 60_000;
const SLACK_FILE_HOST = /(^|\.)slack\.com$|(^|\.)slack-edge\.com$/;
const GENERIC_FETCH = 'Slack would not send that file. Send it again.';
const NO_SPEECH = 'I could not turn that voice clip into words. Speech to text is not set up or is not answering. Type the message, or try again later.';
const NOT_HEARD = 'I could not hear any words in that voice clip. Send it again, or type it.';
const LONG_VOICE = 'That voice clip is too long to read. Send a shorter one.';
const FORWARDED_VOICE = 'I don’t listen to voice clips that came inside a shared message, because it is someone else’s voice. Tell me what it said, or record your own.';

/** The parts of a Slack file this module reads. */
export interface SlackFile { id?: string; name?: string; mimetype?: string; size?: number; url_private_download?: string; url_private?: string }

export type Transcriber = (recording: Recording) => Promise<{ text: string }>;

export interface SlackMediaDeps {
  ticId: string;
  untrusted: boolean;
  fetch: typeof fetch;
  /** Reads a picture on this Mac. Left out in production, so the local model is used. */
  describe?: Describe;
  /** Speech to text. Left out in production, so Codoptic's speech service is used. */
  transcribe?: Transcriber;
}

export type FilesOutcome =
  | { kind: 'none' }
  | { kind: 'reply'; text: string }
  | { kind: 'message'; text: string; facts: { private?: boolean; untrusted?: boolean } };

type Download = { ok: true; bytes: Buffer } | { ok: false; why: string };

/** Raised inside the download when the file is bigger than its cap. The message is ours, never Slack's. */
class TooLarge extends Error {}

const isVoice = (file: SlackFile) => (file.mimetype ?? '').startsWith('audio/') || file.mimetype === 'video/webm';
const isPicture = (file: SlackFile) => (file.mimetype ?? '').startsWith('image/');

/** Reads the files of one message. A message with none of them is 'none' and is handled as text. */
export async function takeFiles(token: string, files: readonly SlackFile[], caption: string, deps: SlackMediaDeps): Promise<FilesOutcome> {
  if (!files.length) return { kind: 'none' };
  const refs: Array<{ name: string; data: string }> = [];
  const notes: string[] = [];
  let heard: string | null = null;

  for (const file of files) {
    const url = file.url_private_download ?? file.url_private;
    if (!url) { notes.push(GENERIC_FETCH); continue; }
    if (isVoice(file)) {
      // Someone else's clip, in a shared or forwarded message, is never listened to.
      if (deps.untrusted) return { kind: 'reply', text: FORWARDED_VOICE };
      const outcome = await voiceClip(token, file, url, deps);
      if (outcome.kind === 'reply') return outcome;
      heard = outcome.text;
      continue;
    }
    const cap = isPicture(file) ? TIC_PICTURE_BYTES_MAX : TIC_FILE_BYTES_MAX;
    const name = file.name ? safeName(file.name) : isPicture(file) ? 'picture.jpg' : 'document';
    if (file.size !== undefined && file.size > cap) { notes.push(`${name} is over ${isPicture(file) ? 'the picture' : '4 MB'} limit, so it is not attached.`); continue; }
    const fetched = await download(token, url, cap, `${name} is too large, so it is not attached.`, deps.fetch);
    if (!fetched.ok) { notes.push(fetched.why); continue; }
    refs.push({ name, data: fetched.bytes.toString('base64') });
  }

  if (heard !== null && !refs.length) {
    return { kind: 'message', text: heard, facts: {} };
  }
  if (!refs.length) return { kind: 'reply', text: notes.join('\n') || GENERIC_FETCH };

  try {
    const composed = await composeMessage(deps.ticId, [caption.trim(), heard ?? ''].filter(Boolean).join('\n'), refs, { via: 'slack', describe: deps.describe });
    const facts = { ...attachedFacts(composed.text), ...(deps.untrusted ? { untrusted: true } : {}) };
    return { kind: 'message', text: notes.length ? `${composed.text}\n\n${notes.join('\n')}` : composed.text, facts };
  } catch (error) {
    // Attachments' own refusals are written for the person; anything else gets a plain line.
    return { kind: 'reply', text: error instanceof Error && error.message ? error.message : 'That file could not be read.' };
  }
}

async function voiceClip(token: string, file: SlackFile, url: string, deps: SlackMediaDeps): Promise<{ kind: 'message'; text: string } | { kind: 'reply'; text: string }> {
  const fetched = await download(token, url, MAX_AUDIO_BYTES, LONG_VOICE, deps.fetch);
  if (!fetched.ok) return { kind: 'reply', text: fetched.why };
  let words: string;
  try {
    const heard = await (deps.transcribe ?? speechToText)({ bytes: fetched.bytes, mime: file.mimetype ?? 'audio/webm' });
    words = heard.text.trim();
  } catch {
    // The service's own message is not shown: it may name a key or an address.
    return { kind: 'reply', text: NO_SPEECH };
  }
  if (!words) return { kind: 'reply', text: NOT_HEARD };
  return { kind: 'message', text: words };
}

/** Downloads one Slack file. Only Slack's own hosts get the token, and a redirect is refused rather than followed. */
async function download(token: string, url: string, cap: number, tooBig: string, fetchFn: typeof fetch): Promise<Download> {
  let host: string;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return { ok: false, why: GENERIC_FETCH };
    host = parsed.hostname;
  } catch {
    return { ok: false, why: GENERIC_FETCH };
  }
  if (!SLACK_FILE_HOST.test(host)) return { ok: false, why: GENERIC_FETCH };
  try {
    const res = await fetchFn(url, {
      headers: { authorization: `Bearer ${token}` },
      redirect: 'manual',
      signal: AbortSignal.timeout(DOWNLOAD_MS),
    });
    if (!res.ok || !res.body) return { ok: false, why: GENERIC_FETCH };
    return { ok: true, bytes: await readCapped(res, cap) };
  } catch (error) {
    if (error instanceof TooLarge) return { ok: false, why: tooBig };
    // The error may carry the address; it is replaced here, so nothing secret is shown.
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

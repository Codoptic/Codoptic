/**
 * A picture, document or voice note sent to Tic on WhatsApp. The bytes are read by the library's own download (the socket
 * decrypts them), checked by the size WhatsApp declares before they are fetched, and never written to disk. Pictures and
 * documents go through attachments' composeMessage as outside information, as on Slack. A voice note from the person is their
 * speech and goes to the speech service; one that was forwarded is someone else's voice and is not listened to.
 */
import { attachedFacts, composeMessage, type Describe } from '../attachments';
import { transcribe as speechToText, MAX_AUDIO_BYTES, type Recording } from '@/lib/agent/freerouter/transcribe';
import { TIC_FILE_BYTES_MAX, TIC_PICTURE_BYTES_MAX } from '@/components/tic/attachFormat';
import { safeName } from '@/lib/remote/attachments';

const GENERIC_FETCH = 'WhatsApp would not send that file. Send it again.';
const NO_SPEECH = 'I could not turn that voice note into words. Speech to text is not set up or is not answering. Type the message, or try again later.';
const NOT_HEARD = 'I could not hear any words in that voice note. Send it again, or type it.';
const LONG_VOICE = 'That voice note is too long to read. Send a shorter one.';
const FORWARDED_VOICE = 'I don’t listen to voice notes that were forwarded, because it is someone else’s voice. Tell me what it said, or record your own.';

export type Transcriber = (recording: Recording) => Promise<{ text: string }>;

export interface WhatsAppMediaDeps {
  ticId: string;
  /** The message was forwarded: its words and files are someone else's. */
  untrusted: boolean;
  /** The library's own download of one message's file. Left out in production, so the socket's is used. */
  download: () => Promise<Buffer>;
  /** Reads a picture on this Mac. Left out in production, so the local model is used. */
  describe?: Describe;
  /** Speech to text. Left out in production, so Codoptic's speech service is used. */
  transcribe?: Transcriber;
}

/** One file as WhatsApp describes it, before any bytes are fetched. */
export interface WhatsAppFile {
  kind: 'picture' | 'document' | 'voice';
  mimetype?: string;
  fileName?: string;
  /** The size WhatsApp declares for the file. */
  size?: number;
}

export type MediaOutcome =
  | { kind: 'reply'; text: string }
  | { kind: 'message'; text: string; facts: { private?: boolean; untrusted?: boolean } };

/** Reads one file sent with a caption. A reply is said back as it is; a message goes to Tic in place of the words. */
export async function takeWhatsAppFile(file: WhatsAppFile, caption: string, deps: WhatsAppMediaDeps): Promise<MediaOutcome> {
  if (file.kind === 'voice') return voiceNote(file, caption, deps);
  const cap = file.kind === 'picture' ? TIC_PICTURE_BYTES_MAX : TIC_FILE_BYTES_MAX;
  const name = file.fileName ? safeName(file.fileName) : file.kind === 'picture' ? 'picture.jpg' : 'document';
  if (file.size !== undefined && file.size > cap) {
    return { kind: 'reply', text: `${name} is over ${file.kind === 'picture' ? 'the picture' : '4 MB'} limit, so it is not attached.` };
  }
  let bytes: Buffer;
  try {
    bytes = await deps.download();
  } catch {
    // The library's error may carry an address; it is replaced here.
    return { kind: 'reply', text: GENERIC_FETCH };
  }
  if (bytes.length > cap) return { kind: 'reply', text: `${name} is too large, so it is not attached.` };
  try {
    const composed = await composeMessage(deps.ticId, caption.trim(), [{ name, data: bytes.toString('base64') }], { via: 'whatsapp', describe: deps.describe });
    return { kind: 'message', text: composed.text, facts: { ...attachedFacts(composed.text), ...(deps.untrusted ? { untrusted: true } : {}) } };
  } catch (error) {
    // Attachments' own refusals are written for the person; anything else gets a plain line.
    return { kind: 'reply', text: error instanceof Error && error.message ? error.message : 'That file could not be read.' };
  }
}

async function voiceNote(file: WhatsAppFile, caption: string, deps: WhatsAppMediaDeps): Promise<MediaOutcome> {
  if (deps.untrusted) return { kind: 'reply', text: FORWARDED_VOICE };
  if (file.size !== undefined && file.size > MAX_AUDIO_BYTES) return { kind: 'reply', text: LONG_VOICE };
  let bytes: Buffer;
  try {
    bytes = await deps.download();
  } catch {
    return { kind: 'reply', text: GENERIC_FETCH };
  }
  if (bytes.length > MAX_AUDIO_BYTES) return { kind: 'reply', text: LONG_VOICE };
  let words: string;
  try {
    words = ((await (deps.transcribe ?? speechToText)({ bytes, mime: file.mimetype ?? 'audio/ogg' })).text ?? '').trim();
  } catch {
    // The service's own message is not shown: it may name a key or an address.
    return { kind: 'reply', text: NO_SPEECH };
  }
  if (!words) return { kind: 'reply', text: NOT_HEARD };
  return { kind: 'message', text: [caption.trim(), words].filter(Boolean).join('\n'), facts: {} };
}

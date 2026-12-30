/**
 * The turn logic for hands-free talk with Tic. Pure: no microphone, no speech, no timers. VoiceMode feeds it events
 * (speech heard, a pause, words back, reply text, Tic busy, an approval waiting) and does what the state says.
 */

/** What is on screen while an approval waits. Approvals are never answered by voice. */
export const APPROVAL_LINE = 'That needs your yes on screen';

/**
 * off: not listening (not started yet, paused, the page was hidden, or the sound needs a tap).
 * listening: the microphone is open for the person.
 * thinking: the turn is with the words service or with Tic, and nothing is being read yet.
 * speaking: sentences of the reply are being read aloud.
 * waiting: an approval or choice is on screen; the microphone is closed.
 */
export type TurnPhase = 'off' | 'listening' | 'thinking' | 'speaking' | 'waiting';

export interface TurnState {
  phase: TurnPhase;
  muted: boolean;
  /** Speech was heard in the current listen. A turn with no speech is never sent. */
  heard: boolean;
  /** Counts turns, so a late answer for an old turn is ignored. */
  turn: number;
  /** The words the person said in this turn, once the words service answered. */
  words: string | null;
  /** True from "words back" until the words are sent to Tic. The status says Got it. */
  sending: boolean;
  /** Tic's reply id from before this turn's words were sent. undefined until they are sent. */
  baseline: string | null | undefined;
  /** This turn is waiting for Tic's reply. */
  awaitingReply: boolean;
  /** A reply for this turn has arrived. */
  gotReply: boolean;
  /** Tic was seen working on this turn. Only then does "not busy" mean the turn is over. */
  busySeen: boolean;
  /** Sentences ready to read, in order. The first one is being read while the rest wait. */
  queue: string[];
  /** Characters of the reply already queued or skipped. */
  readChars: number;
  /** The person pressed stop: this reply is not read any more. */
  silenced: boolean;
  /** An approval is on screen: reply text is passed over, not queued. */
  waitingBlock: boolean;
  /** One short line for the person: a problem, or what to do next. */
  note: string | null;
  /** The words of this reply already read aloud, so far. */
  spoken: string;
  /** What Tic had said when the person spoke over it or pressed stop. Sent with their next words, once, so the model knows what was heard. */
  interrupted: string | null;
  /** The sentences still unread when the person spoke over Tic, read after all if nobody did. */
  cut: string[];
}

export type TurnEvent =
  | { type: 'start'; needsTap: boolean }
  | { type: 'mic-failed'; note: string }
  | { type: 'speech' }
  | { type: 'pause' }
  | { type: 'heard'; words: string }
  | { type: 'nothing-heard' }
  /** The sound was not speech (a tone, a hum, or noise the model dropped): listen again with no note. */
  | { type: 'quiet' }
  | { type: 'transcribe-failed'; note: string }
  | { type: 'sent'; turn: number; ok: boolean; error?: string; baseline: string | null }
  /** `asked` is the person's message being answered, when the screen knows it. */
  | { type: 'live'; text: string; asked?: string | null }
  | { type: 'reply'; id: string; text: string; asked?: string | null }
  | { type: 'busy'; on: boolean; asked?: string | null }
  | { type: 'said' }
  | { type: 'stop' }
  /** The person spoke over Tic while it was being read. */
  | { type: 'interrupt' }
  /** Nobody spoke after all: the microphone had heard Tic. */
  | { type: 'false-alarm' }
  | { type: 'waiting'; on: boolean }
  | { type: 'mute'; on: boolean }
  | { type: 'tap' }
  | { type: 'hide' }
  | { type: 'blocked'; note: string }
  | { type: 'note'; note: string };

export function initialTurn(): TurnState {
  return {
    phase: 'off',
    muted: false,
    heard: false,
    turn: 0,
    words: null,
    sending: false,
    baseline: undefined,
    awaitingReply: false,
    gotReply: false,
    busySeen: false,
    queue: [],
    readChars: 0,
    silenced: false,
    waitingBlock: false,
    note: null,
    spoken: '',
    interrupted: null,
    cut: [],
  };
}

/** Sentences of a reply that are complete. `final` says the reply has ended, so the rest is taken as it is. */
export function takeSentences(text: string, from: number, final: boolean): { chunk: string; upTo: number } {
  const rest = text.slice(from);
  if (rest.length === 0) return { chunk: '', upTo: from };
  if (final) return { chunk: rest.trim(), upTo: text.length };
  // A sentence ends at . ! ? followed by a space, or at a line break. A full stop at the very end of the text so far is not
  // taken yet, because "3." may still become "3.5".
  const end = /(?:[.!?…]+["'”’)\]]*(?=\s)|\n+)/g;
  let cut = -1;
  let match: RegExpExecArray | null;
  while ((match = end.exec(rest))) cut = match.index + match[0].length;
  if (cut < 0) return { chunk: '', upTo: from };
  return { chunk: rest.slice(0, cut).trim(), upTo: from + cut };
}

/** Words for a speech voice: no code, links or markup. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_~>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** What a speech model wrote for sounds, such as "[music]", removed. Empty when nothing was said. */
export function heardWords(text: string): string {
  return text.replace(/\[[^\]]*\]/g, ' ').replace(/^\s*\([^)]*\)\s*$/, '').replace(/\s+/g, ' ').trim();
}

const wordsOf = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [];

/** True when what was heard is Tic's own words coming back through the microphone. */
export function echoes(heard: string, said: string): boolean {
  const words = wordsOf(heard);
  const known = new Set(wordsOf(said));
  return words.length >= 3 && words.filter((word) => known.has(word)).length >= words.length * 0.8;
}

/** What the person has heard of the reply: the sentences read, and the one being read when they spoke over it. */
function heardSoFar(s: TurnState): string {
  return [s.spoken, s.queue[0]].filter(Boolean).join(' ');
}

/** Where the turn goes next once its queue and its reply are settled. */
function settle(s: TurnState): TurnState {
  if (s.phase !== 'thinking' && s.phase !== 'speaking') return s;
  if (s.queue.length > 0) return { ...s, phase: 'speaking' };
  if (s.awaitingReply) return { ...s, phase: 'thinking' };
  return {
    ...s,
    phase: 'listening',
    heard: false,
    sending: false,
    note: s.gotReply ? null : 'Tic did not answer. Say it again.',
  };
}

/** Queues the new sentences of a reply. While silenced or waiting, the place is kept but nothing is read. */
function queueReply(s: TurnState, text: string, final: boolean): TurnState {
  const { chunk, upTo } = takeSentences(text, s.readChars, final);
  const readChars = Math.max(s.readChars, upTo);
  if (s.silenced || s.waitingBlock) return { ...s, readChars };
  return { ...s, queue: chunk ? [...s.queue, chunk] : s.queue, readChars };
}

/** While an earlier message is still being answered, its words are not the answer to what was just said. */
const answersAnother = (s: { words: string | null }, asked: string | null | undefined): boolean =>
  asked !== undefined && s.words !== null && (asked ?? '').trim() !== s.words.trim();

export function turnReducer(s: TurnState, event: TurnEvent): TurnState {
  switch (event.type) {
    case 'start':
      return { ...s, phase: event.needsTap ? 'off' : 'listening', note: event.needsTap ? 'Tap the face to start.' : null };

    case 'mic-failed':
      return { ...s, phase: 'off', heard: false, note: event.note };

    case 'speech':
      return s.phase === 'listening' && !s.muted && !s.heard ? { ...s, heard: true } : s;

    case 'pause':
      // A turn ends after a pause only when speech was heard; a silent stretch is not sent.
      if (s.phase !== 'listening' || !s.heard) return s;
      return { ...s, phase: 'thinking', heard: false, sending: false, note: null };

    case 'heard':
      if (s.phase !== 'thinking' || s.sending) return s;
      return {
        ...s,
        turn: s.turn + 1,
        words: event.words,
        sending: true,
        baseline: undefined,
        awaitingReply: false,
        gotReply: false,
        busySeen: false,
        queue: [],
        readChars: 0,
        silenced: false,
        spoken: '',
        cut: [],
        note: null,
      };

    case 'nothing-heard':
      return s.phase === 'thinking' ? { ...s, phase: 'listening', sending: false, note: 'No words were heard. Try again.' } : s;

    case 'quiet':
      return s.phase === 'thinking' ? { ...s, phase: 'listening', sending: false, note: null } : s;

    case 'transcribe-failed':
      return s.phase === 'thinking' ? { ...s, phase: 'listening', sending: false, note: event.note } : s;

    case 'sent': {
      if (event.turn !== s.turn || !s.sending) return s;
      if (!event.ok) return { ...s, phase: 'listening', sending: false, note: event.error ?? 'Could not send that to Tic. Try again.' };
      return { ...s, sending: false, baseline: event.baseline, awaitingReply: true, interrupted: null };
    }

    case 'live': {
      if (!s.awaitingReply || s.baseline === undefined || answersAnother(s, event.asked)) return s;
      const next = queueReply(s, event.text, false);
      return settle(next);
    }

    case 'reply': {
      if (!s.awaitingReply || s.baseline === undefined || event.id === s.baseline || answersAnother(s, event.asked)) return s;
      const next = queueReply({ ...s, awaitingReply: false, gotReply: true }, event.text, true);
      return settle(next);
    }

    case 'busy': {
      if (event.on) return s.awaitingReply ? { ...s, busySeen: true } : s;
      // Between an earlier turn and this one Tic is briefly idle: that is not the end of this wait.
      if (!s.awaitingReply || !s.busySeen || answersAnother(s, event.asked)) return s;
      return settle({ ...s, awaitingReply: false });
    }

    case 'said': {
      if (s.phase !== 'speaking' && s.phase !== 'waiting') return s;
      const queue = s.queue.slice(1);
      const spoken = s.queue[0] !== undefined ? [s.spoken, s.queue[0]].filter(Boolean).join(' ') : s.spoken;
      if (s.phase === 'waiting') return { ...s, queue, spoken };
      return settle({ ...s, queue, spoken });
    }

    case 'stop':
      if (s.phase !== 'speaking' && s.phase !== 'waiting') return s;
      return settle({ ...s, queue: [], silenced: true, phase: 'thinking', interrupted: heardSoFar(s) });

    case 'interrupt':
      // The person spoke over the reply: it stops here, and their words are listened for at once.
      if (s.phase !== 'speaking') return s;
      return { ...s, phase: 'listening', queue: [], cut: s.queue, silenced: true, heard: true, interrupted: heardSoFar(s), note: null };

    case 'false-alarm':
      if (s.interrupted === null || (s.phase !== 'listening' && s.phase !== 'thinking') || s.sending) return s;
      return {
        ...s,
        phase: s.cut.length ? 'speaking' : 'listening',
        queue: s.cut,
        cut: [],
        silenced: false,
        interrupted: null,
        heard: false,
        note: 'Tic may have heard itself, so speaking over it is now off. Tap the face to stop it.',
      };

    case 'waiting':
      if (event.on) return { ...s, phase: 'waiting', heard: false, queue: [APPROVAL_LINE], waitingBlock: true };
      if (s.phase !== 'waiting') return { ...s, waitingBlock: false };
      // Back to what was happening: a turn still waiting for Tic, or listening again.
      if (!s.awaitingReply) return { ...s, queue: [], waitingBlock: false, phase: 'listening', heard: false, sending: false };
      return settle({ ...s, queue: [], waitingBlock: false, phase: 'thinking' });

    case 'mute':
      return { ...s, muted: event.on, heard: event.on ? false : s.heard };

    case 'tap':
      if (s.phase !== 'off') return s;
      if (s.queue.length > 0) return { ...s, phase: 'speaking', note: null };
      // A turn whose words were not read before the page was hidden has nothing to wait for, so it listens again.
      if (s.sending || s.awaitingReply) return { ...s, phase: 'thinking', note: null };
      return { ...s, phase: 'listening', note: null };

    case 'hide':
      return { ...s, phase: 'off', heard: false, note: 'Paused while this page was in the background. Tap the face to carry on.' };

    case 'blocked':
      return { ...s, phase: 'off', note: event.note };

    case 'note':
      return { ...s, note: event.note };
  }
}

import type { FaceState } from './Face';
import type { ChoiceEntry, LiveTurn, StreamEvent } from './liveTypes';

/** After this long with no new words or steps, the screen says Tic is taking a while and offers Stop. */
export const STALL_MS = 45_000;
/** How long the face shows "done" after a reply arrives. */
export const JUST_REPLIED_MS = 2_000;

export interface DeltaResult {
  live: LiveTurn | null;
  /** The pieces no longer fit: read the whole view again. */
  resync: boolean;
}

type Delta = Extract<StreamEvent, { type: 'delta' }>;

/** Adds one piece of text. `at` is the length the text had before this piece; a mismatch means a piece was missed. */
export function applyDelta(live: LiveTurn | null, event: Pick<Delta, 'turn' | 'at' | 'text'>, now: number): DeltaResult {
  if (live && live.turn === event.turn) {
    if (live.text.length !== event.at) return { live, resync: true };
    return { live: { ...live, text: live.text + event.text }, resync: false };
  }
  if (event.at !== 0) return { live, resync: true };
  return { live: { turn: event.turn, text: event.text, steps: [], startedAt: now }, resync: false };
}

/** Picks the newer of what the screen has and what a read brought back. Words and steps never go backwards within one reply. */
export function mergeSnapshot(current: LiveTurn | null, incoming: LiveTurn | null | undefined): LiveTurn | null {
  if (!incoming) return null;
  if (!current || current.turn !== incoming.turn) return incoming;
  const newer = incoming.text.length >= current.text.length && incoming.steps.length >= current.steps.length;
  return newer ? incoming : current;
}

export interface FaceInputs {
  paused: boolean;
  asking: boolean;
  live: LiveTurn | null;
  busy: boolean;
  recording: boolean;
  replied: boolean;
  /** A job, such as a goal, still runs between messages. */
  jobs?: boolean;
}

/** Which face to show. The order is the order of importance: a pause beats everything, a question beats motion. */
export function faceStateOf(input: FaceInputs): FaceState {
  if (input.paused) return 'asleep';
  if (input.asking) return 'asking';
  if (input.live?.steps.some((step) => !step.done)) return 'working';
  if (input.busy) return 'thinking';
  if (input.recording) return 'listening';
  if (input.jobs) return 'working';
  if (input.replied) return 'done';
  return 'idle';
}

export const STATUS_WORDS: Record<FaceState, string> = {
  idle: 'Ready',
  listening: 'Listening',
  thinking: 'Thinking',
  working: 'Working',
  asking: 'Needs you',
  done: 'Replied',
  asleep: 'Paused',
};

/** Choices are open until the person writes a message after them. */
export function choiceOpen(entries: ChoiceEntry[], index: number): boolean {
  const choices = entries[index]?.choices;
  if (!choices || choices.options.length === 0) return false;
  return !entries.slice(index + 1).some((entry) => entry.role === 'you');
}

export function lastIndexWhere(entries: ChoiceEntry[], role: ChoiceEntry['role']): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    if (entries[index]?.role === role) return index;
  }
  return -1;
}

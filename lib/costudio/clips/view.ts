/**
 * What the screens read about "Make a real clip" on this Mac. No server imports: the browser and the routes both use it.
 * 'cannot' means this Mac can never make clips (not Apple silicon, or too little memory); 'notSetUp' means a yes would
 * download and install what is needed; 'settingUp' means a set-up is running now; 'ready' means a clip can be made.
 */
export type ClipSetupState = 'cannot' | 'notSetUp' | 'settingUp' | 'ready';

export interface ClipSetupView {
  state: ClipSetupState;
  /** The one plain line for the person: why it cannot, or what blocks a yes. Null when nothing is in the way. */
  why: string | null;
  /** The download size read from Hugging Face, or null when it is not known yet. */
  downloadBytes: number | null;
  /** Free bytes on the disk that holds the clip program, or null when not read. */
  freeBytes: number | null;
  /** The least memory this Mac needs, in gigabytes. */
  memoryNeededGb: number;
  /** The label of the step that is running or failed, or null. */
  step: string | null;
  /** The number of the step that is running (1-based), or 0 when none. */
  stepNumber: number;
  /** How many steps the set-up has in all. */
  steps: number;
  /** The line the set-up last said: progress, a stop, or a failure. Null when there is none. */
  says: string | null;
  /** The licences of what is downloaded, as plain sentences. */
  licences: string[];
}

/** The least memory a Mac needs to make a clip: the run peaks near 26 GB, so 32 GB is the floor. */
export const CLIP_MEMORY_GB = 32;

/** The one plain line a clip gets when this Mac is not set up for it yet. */
export const CLIP_NOT_SET_UP = 'Make a real clip is not set up on this Mac yet. Set it up first, then ask again.';

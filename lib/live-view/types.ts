/** Who may act on what is shown: the agent alone, the person alone, or both at once. */
export type ControlMode = 'agent' | 'person' | 'together';

export interface Frame {
  /** JPEG, base64. */
  data: string;
  /** The page's own size, which clicks are measured in. The picture may be smaller. */
  width: number;
  height: number;
}

/** What the agent is doing, for its pointer and the line under the picture. Never what it typed into a private field. */
export interface Doing {
  words: string;
  x?: number;
  y?: number;
  press?: boolean;
}

export type PersonInput =
  | { kind: 'move' | 'drag'; x: number; y: number }
  | { kind: 'down' | 'up'; x: number; y: number; button?: 'left' | 'right'; count?: number; held?: number }
  | { kind: 'wheel'; x: number; y: number; dx: number; dy: number }
  | { kind: 'text'; text: string }
  | { kind: 'key'; key: string }
  /** The answer to a box the page put up. */
  | { kind: 'answer'; ok: boolean; text?: string };

/** "Are you sure?" and the like, brought up by the person's own click. */
export interface PageBox { kind: 'alert' | 'confirm' | 'prompt'; message: string; value: string }

export interface SourceView {
  id: string;
  kind: 'browser' | 'tests' | 'app';
  /** "Google Chrome", "Test browser", "Notes". */
  where: string;
  title: string;
  url: string;
  /** Whether the person can use it from here. */
  usable: boolean;
  /** Whether it can be brought to the front on the Mac. */
  revealable: boolean;
  /** Why there is no picture, when there cannot be one. */
  note?: string;
}

export interface ScreenState {
  sources: SourceView[];
  current: string | null;
  mode: ControlMode;
  doing: Doing | null;
  /** The agent is holding still until the person hands back. */
  waiting: boolean;
  /** Something only the person can do, such as a CAPTCHA or a code. */
  need?: string;
  /** The page waits for the person to answer this. */
  box?: PageBox;
}

export type ScreenMessage = { type: 'state'; state: ScreenState } | { type: 'frame'; source: string; frame: Frame } | { type: 'ended' };

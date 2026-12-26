/** The browsers Codoptic works in, in the order they are offered. */
export const BROWSER_IDS = ['chrome', 'safari', 'edge', 'brave'] as const;
export type BrowserId = (typeof BROWSER_IDS)[number];

export interface TabBrief {
  tabId: number;
  url: string;
  title: string;
}

/** What page.js answers for one frame of a page. */
export interface FrameRead {
  /** Counts up when something changes its look but not its words. */
  looks?: number;
  frameId: number;
  lines: string[];
  cut: boolean;
  busy?: boolean;
  /** A check for a person that is on the page and not passed yet. */
  check?: string;
  /** How long the page had been still. Missing from an extension older than 1.4. */
  stillMs?: number;
  url: string;
  title: string;
  error?: string;
}

export interface Located {
  role: string;
  name: string;
  secret: boolean;
  disabled: boolean;
  /** The row, card or section it belongs to. */
  near?: string;
  dropdown?: boolean;
  /** A button, link or tick box: letters sent to it would land in whatever field has the cursor. */
  typeless?: boolean;
  readOnly?: boolean;
  /** A field the browser takes only its own way of writing for: date, time, range and the like. */
  writes?: string;
  /** It offers choices while one types. */
  suggests?: boolean;
  /** Whether a tick box or switch is on. */
  on?: boolean;
  file: boolean;
  /** Pressing it hands in a form. Missing from an extension older than 1.1. */
  submits?: boolean;
  /** It belongs to a search, so Enter there finds things and sends nothing. */
  search?: boolean;
  /** Where it leads: a link's address, or a form's method and address. Missing from an extension older than 1.2. */
  leads?: string;
  covered: string | null;
  x: number;
  y: number;
  /** Whether x and y are known in the window. Not for a frame of another site. */
  placed: boolean;
  url: string;
  error?: string;
}

/** One way into a browser: the extension, or Apple scripting for Safari. */
export interface BrowserDriver {
  browser: BrowserId;
  /** Whether the browser can make clicks and keys that a page sees as a person's. */
  realInput: boolean;
  call<T>(method: string, params?: Record<string, unknown>, signal?: AbortSignal): Promise<T>;
  /** What a tab sends without being asked. Missing for Safari. */
  onTab?: (tabId: number, listener: (message: Record<string, unknown>) => void) => () => void;
}

export class BrowserError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'BrowserError';
  }
}

export interface BrowserStatus {
  id: BrowserId;
  name: string;
  installed: boolean;
  /** The person pressed Connect: the browser may start Codoptic's helper (or, for Safari, scripting is on). */
  setUp: boolean;
  connected: boolean;
  paused: boolean;
  version?: string;
  extension?: string;
  /** How many browser profiles have the extension connected. */
  profiles: number;
}

export interface BrowsersView {
  browsers: BrowserStatus[];
  defaultBrowser: BrowserId;
  /** The folder to pick with "Load unpacked". */
  extensionFolder: string;
  extensionVersion: string;
  supported: boolean;
  /** Sign-ins saved for the agent: the site and the user, never the password. */
  logins?: Array<{ id: string; site: string; user: string }>;
}

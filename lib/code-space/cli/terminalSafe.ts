/**
 * Output helpers for the terminal commands. Text from a run is not trusted: a run can name a file, a command or a
 * conversation with escape sequences in it, and a terminal would obey them. So every run-sourced string goes through
 * stripControl before it is printed, and colour is added afterwards, only where a person is looking at a terminal.
 */

// OSC (window title and friends), CSI (cursor and colour), then any other escape, then every other C0/C1 control except
// tab and newline. A carriage return is removed too, so a run cannot send the cursor back over a line.
const OSC = /\u001b\][\s\S]*?(?:\u0007|\u001b\\)/g;
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;
// What is left of an escape after the forms above: the escape and the character that follows it.
const ESCAPE = /\u001b[\s\S]?/g;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** The text with every terminal control sequence removed. Tabs and newlines are kept. */
export function stripControl(text: string): string {
  return text.replace(OSC, '').replace(CSI, '').replace(ESCAPE, '').replace(CONTROL, '').replace(/\r/g, '');
}

/** The text cut to a length, with an ellipsis when it was cut. Works on the stripped text. */
export function clip(text: string, max: number): string {
  const clean = stripControl(text).replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, Math.max(0, max - 1))}…` : clean;
}

export interface Style {
  color: boolean;
  bold(text: string): string;
  dim(text: string): string;
  green(text: string): string;
  red(text: string): string;
  yellow(text: string): string;
  cyan(text: string): string;
}

/** Colour is used only on a terminal, and never when NO_COLOR is set (to any value) or TERM is dumb. */
export function colourOn(isTerminal: boolean, env: Record<string, string | undefined>): boolean {
  return isTerminal && env.NO_COLOR === undefined && env.TERM !== 'dumb';
}

export function makeStyle(color: boolean): Style {
  const wrap = (open: number, close: number) => (text: string) => (color ? `\u001b[${open}m${text}\u001b[${close}m` : text);
  return {
    color,
    bold: wrap(1, 22),
    dim: wrap(2, 22),
    green: wrap(32, 39),
    red: wrap(31, 39),
    yellow: wrap(33, 39),
    cyan: wrap(36, 39),
  };
}

/** A relative age for a timestamp: "just now", "4m ago", "3h ago", "2d ago". */
export function ago(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h ago`;
  return `${Math.round(hours / 24)}d ago`;
}

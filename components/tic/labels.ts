/** Words and small helpers the Tic screens share. Plain, short words: these are read by the person. */
import type { ActionKind } from '@/lib/tic/policy';
import { ROUTINE_FAILURE_LIMIT, type AuditRow, type Routine, type RoutineChannel, type RoutineRun, type TicColour, type Via, type Watch } from '@/lib/tic/types';

/** The short label on an approval: what kind of thing it will do. */
export const KIND_WORDS: Record<ActionKind, string> = {
  send: 'Send',
  delete: 'Delete',
  move: 'Move',
  buy: 'Buy',
  share: 'Share',
  reach: 'Open',
  read: 'Run',
  note: 'Run',
  remember: 'Remember',
  routine: 'Schedule',
  change: 'Change',
  never: 'Run',
};

/** The approve button names the action, so a habit click cannot approve something the person did not read. */
export const APPROVE_WORDS: Record<ActionKind, string> = {
  send: 'Yes, send it',
  delete: 'Yes, delete it',
  move: 'Yes, move them',
  buy: 'Yes, buy it',
  share: 'Yes, share it',
  reach: 'Yes, open it',
  read: 'Yes, run it',
  note: 'Yes, save it',
  remember: 'Yes, remember it',
  routine: 'Yes, schedule it',
  change: 'Yes, make the change',
  never: 'Yes, run it',
};

/** A press or typing on a web page is judged as a send, but saying "send" for it would not tell the person what happens. */
const PAGE_WORDS: Record<string, { kind: string; yes: string }> = {
  browse_click: { kind: 'Press', yes: 'Yes, press it' },
  browse_fill: { kind: 'Type', yes: 'Yes, type it' },
};

/** An agreement to email people is not a share: it says what it lets the agent do. */
const AGREE_WORDS: Record<string, { kind: string; yes: string }> = {
  agree_agent: { kind: 'Agree to emails', yes: 'Yes, it may email them' },
};

export const approvalWords = (approval: { tool: string; kind: ActionKind }): { kind: string; yes: string } =>
  (approval.kind === 'send' ? PAGE_WORDS[approval.tool] : undefined) ?? AGREE_WORDS[approval.tool] ?? { kind: KIND_WORDS[approval.kind], yes: APPROVE_WORDS[approval.kind] };

export const ALLOWED_WORDS: Record<AuditRow['by'], string> = {
  free: 'No ask needed',
  rule: 'By a rule',
  approval: 'Your yes',
  asked: 'Your own words asked for it',
  refused: 'Refused',
};

const TOOL_WORDS: Record<string, string> = {
  browse_click: 'Clicked on a web page',
  browse_fill: 'Filled in a web form',
  browse_open: 'Opened a web page',
  browse_read: 'Read a web page',
  calendar_add: 'Added a calendar event',
  calendar_delete: 'Deleted a calendar event',
  calendar_events: 'Looked at calendar events',
  gcal_add: 'Added a calendar event',
  gcal_delete: 'Deleted a calendar event',
  gcal_events: 'Looked at calendar events',
  contacts_find: 'Looked up a contact',
  drive_read: 'Read a Drive file',
  drive_search: 'Searched Drive',
  gmail_draft: 'Wrote an email draft',
  gmail_read: 'Read an email',
  gmail_search: 'Searched email',
  gmail_send: 'Sent an email',
  mail_read: 'Read an email',
  mail_search: 'Searched email',
  mail_send: 'Sent an email',
  mac_act: 'Used an app on this Mac',
  mac_apps: 'Listed apps on this Mac',
  mac_look: 'Looked at this Mac',
  note_create: 'Made a note',
  notes_search: 'Searched notes',
  reminder_add: 'Set a reminder',
  create_reminder: 'Set a reminder',
  reminder_done: 'Marked a reminder done',
  reminders_list: 'Looked at reminders',
  create_routine: 'Set a routine',
  list_routines: 'Looked at routines',
  remove_routine: 'Removed a routine',
  add_watch: 'Set a watch',
  list_watches: 'Looked at watches',
  remove_watch: 'Removed a watch',
  run_script: 'Ran a script in the Tic folder',
  file_restore: 'Put a file back from its copy',
  get_file: 'Downloaded a file',
  add_package: 'Installed packages for scripts',
  install_software: 'Installed software with Homebrew',
};

/** A tool's name in plain words. An unknown tool gets its name tidied, never shown raw with its underscores. */
export function toolWords(tool: string): string {
  const known = TOOL_WORDS[tool];
  if (known) return known;
  const words = tool.replace(/[_.]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : 'Did something';
}

export const COLOURS: Record<TicColour, { hex: string; word: string }> = {
  blue: { hex: '#7d95ff', word: 'Blue' },
  violet: { hex: '#b48cff', word: 'Violet' },
  teal: { hex: '#3fd0b8', word: 'Teal' },
  amber: { hex: '#e8be5a', word: 'Amber' },
  rose: { hex: '#ff7fa8', word: 'Rose' },
  green: { hex: '#6fd17a', word: 'Green' },
};

export const VIA_WORDS: Record<Via, string> = {
  phone: 'From your phone',
  mac: 'From this Mac',
  telegram: 'From Telegram',
  slack: 'From Slack',
  whatsapp: 'From WhatsApp',
  email: 'From email',
  routine: 'From a routine',
  goal: 'Working on your goal',
  checkin: 'From a check-in',
  tic: 'From another Tic',
};

export const OUTCOME_WORDS: Record<RoutineRun['outcome'], string> = {
  ran: 'Ran',
  nothing: 'Nothing to report',
  held: 'Held',
  missed: 'Missed',
  failed: 'Failed',
  skipped: 'Skipped',
};

export const TASK_WORDS = { open: 'Open', needs_you: 'Needs you', done: 'Done' } as const;

export const CHECK_EVERY: ReadonlyArray<{ minutes: number; label: string }> = [
  { minutes: 15, label: 'Every 15 minutes' },
  { minutes: 30, label: 'Every 30 minutes' },
  { minutes: 60, label: 'Every hour' },
  { minutes: 120, label: 'Every 2 hours' },
  { minutes: 240, label: 'Every 4 hours' },
  { minutes: 480, label: 'Every 8 hours' },
];

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
export const isClock = (value: string): boolean => CLOCK.test(value);

/** Adds dictated words after what is already typed. */
export const addWords = (now: string, words: string): string => (now.trim() ? `${now.trimEnd()} ${words}` : words);

/** A time such as 9:05 am, for the person's own clock. */
export function clockOf(at: number): string {
  return new Date(at).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' });
}

/** Day and time: "Today 9:05 am", "Mon 9:05 am" within a week, or a date. */
export function whenOf(at: number, now: number): string {
  const day = new Date(at);
  const today = new Date(now);
  const sameDay = day.toDateString() === today.toDateString();
  if (sameDay) return `Today ${clockOf(at)}`;
  const days = Math.abs(at - now) / 86_400_000;
  if (days < 6) return `${day.toLocaleDateString('en-AU', { weekday: 'short' })} ${clockOf(at)}`;
  return `${day.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })} ${clockOf(at)}`;
}

/** The day a message was sent: Today, Yesterday, a weekday within the week, or a date. */
export function dayOf(at: number, now: number): string {
  const day = new Date(at);
  const today = new Date(now);
  const midnight = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const gap = Math.round((midnight(today) - midnight(day)) / 86_400_000);
  if (gap <= 0) return 'Today';
  if (gap === 1) return 'Yesterday';
  if (gap < 7) return day.toLocaleDateString('en-AU', { weekday: 'long' });
  const sameYear = day.getFullYear() === today.getFullYear();
  return day.toLocaleDateString('en-AU', sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
}

/** A greeting for the time of day. Before dawn counts as evening. */
export function greetingOf(hour: number): string {
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 18) return 'Good afternoon';
  return 'Good evening';
}

/** The three looks and what each is like, in plain words, for the settings picker. */
export const LOOK_CHOICES = [
  { id: 'orbit', label: 'Orbit', hint: 'A round face with two moons' },
  { id: 'tick', label: 'Tick', hint: 'A tick mark with a face' },
  { id: 'pip', label: 'Pip', hint: 'A soft shape with a little antenna' },
] as const;

const WATCH_ACCOUNT: Record<'gmail' | 'apple' | 'tic', string> = { gmail: 'Gmail', apple: 'Mac Mail', tic: 'Tic’s mailbox' };

/** What a watch looks for, in plain words. */
export function watchWords(watch: Watch): string {
  const source = watch.source;
  if (source.kind === 'page') return `Page: ${source.url}${source.partFrom ? ` · part from “${source.partFrom}”` : ''}`;
  if (source.kind === 'number') return `Price or number “${source.label}” on ${source.url}`;
  if (source.kind === 'folder') return `Folder: ${source.path}${source.groups?.length ? ` · ${source.groups.join(', ')}` : ''}`;
  if (source.kind === 'calendar') return `Calendar changes, next ${source.days} days`;
  const who = source.sender ? `from ${source.sender}` : '';
  const about = source.subject ? `about ${source.subject}` : '';
  return [`${WATCH_ACCOUNT[source.account]}`, who, about].filter(Boolean).join(' · ');
}

/** Where a routine's result goes, in plain words. */
export const CHANNEL_WORDS: Record<RoutineChannel, string> = {
  all: 'Every channel set up',
  app: 'App only',
  phone: 'Phone',
  telegram: 'Telegram',
  slack: 'Slack',
  whatsapp: 'WhatsApp',
  email: 'Email',
};

/**
 * The failure line under a routine: a streak still running, or why it was turned off. Null when nothing has failed.
 * A routine the person switched off keeps its count, so only a streak at the limit reads as turned off.
 */
export function failureWords(routine: Pick<Routine, 'enabled' | 'failures' | 'lastError'>): string | null {
  if (routine.failures <= 0) return null;
  const reason = routine.lastError ? ` Last reason: ${routine.lastError}` : '';
  if (!routine.enabled && routine.failures >= ROUTINE_FAILURE_LIMIT) return `Turned off after ${routine.failures} failures in a row.${reason}`;
  return `Failed ${routine.failures} ${routine.failures === 1 ? 'time' : 'times'} in a row.${reason}`;
}

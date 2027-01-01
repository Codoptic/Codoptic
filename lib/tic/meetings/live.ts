/**
 * The calendar event and recent mail a meeting note reads, through the connectors the person turned on. Nothing is sent or
 * changed here. Tests pass a fake Calendar and Mail runner.
 */
import { appleTools, calendarSnapshot, runOsascript, type CalendarSnapshot, type JxaRunner } from '../connectors/apple';
import { googleTools } from '../connectors/google';
import { readSettings } from '../settings';
import { appsOn } from '@/lib/google/scopes';
import { plain } from './notes';

export interface EventFacts {
  title: string;
  start: string;
  end: string;
  location: string;
  notes: string;
  guests: string[];
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** The Mac Calendar event with this title in the next two weeks, or the one that starts soonest after `now`. */
export async function findEvent(ticId: string, title: string, now: number, runner: JxaRunner = runOsascript): Promise<EventFacts | undefined> {
  const settings = await readSettings(ticId);
  if (settings.apple?.on !== true) return undefined;
  const tool = appleTools(true, runner).find((item) => item.spec.name === 'calendar_events');
  if (!tool) return undefined;
  const outcome = await tool.run({ from: new Date(now - HOUR).toISOString(), to: new Date(now + 14 * DAY).toISOString() }, { ticId, via: 'routine' });
  if (outcome.failed) return undefined;
  const wanted = plain(title);
  const line = outcome.text.split('\n').find((item) => item.startsWith('- ') && plain(item).includes(wanted));
  const id = line ? /\(id ([^,)]+)/.exec(line)?.[1] : undefined;
  if (!id) return undefined;
  const snapshot: CalendarSnapshot | undefined = await calendarSnapshot(id, runner);
  if (!snapshot) return undefined;
  return { title: snapshot.title, start: snapshot.start, end: snapshot.end, location: snapshot.location, notes: snapshot.notes, guests: snapshot.attendees };
}

/** The names of the tools the meeting code calls. A rename fails a test, so these never go silently empty. */
export const MAIL_SEARCH = { gmail: 'gmail_search', apple: 'mail_search' } as const;

/**
 * The first lines of recent mail with one address, as the mail tool wrote them. Throws when mail is not on, the tool is
 * missing, or the search fails: the preparation says so, rather than showing no mail.
 */
export async function recentMail(ticId: string, address: string): Promise<string[]> {
  const settings = await readSettings(ticId);
  const useGmail = settings.google?.on === true && appsOn(settings.google?.apps).includes('gmail');
  if (!useGmail && settings.apple?.on !== true) throw new Error('Turn on Gmail or Mac Mail so Tic can check recent mail.');
  const tool = useGmail
    ? googleTools(true, {}, settings.google?.apps).find((item) => item.spec.name === MAIL_SEARCH.gmail)
    : appleTools(true).find((item) => item.spec.name === MAIL_SEARCH.apple);
  if (!tool) throw new Error('The mail search tool is not available, so recent mail was not read.');
  const input = useGmail ? { query: `newer_than:180d ${address}`, max: 3 } : { query: address, days: 180 };
  const outcome = await tool.run(input, { ticId, via: 'routine', private: true });
  if (outcome.failed) throw new Error('The mail search did not answer, so recent mail was not read.');
  return outcome.text.split('\n').map((line) => line.trim()).filter((line) => line.length > 0).slice(0, 3).map((line) => line.slice(0, 240));
}

/**
 * The calendar event and recent mail a meeting note reads, through the connectors the person turned on. Nothing is sent or
 * changed here. Tests pass a fake Calendar and Mail runner.
 */
import { appleTools, calendarSnapshot, runOsascript, type CalendarSnapshot, type JxaRunner } from '../connectors/apple';
import { googleTools } from '../connectors/google';
import { readSettings } from '../settings';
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

/** The first lines of recent mail with one address, as the mail tool wrote them. Empty when no mail account is on. */
export async function recentMail(ticId: string, address: string): Promise<string[]> {
  const settings = await readSettings(ticId);
  const useGmail = settings.google?.on === true;
  const tool = useGmail
    ? googleTools(true).find((item) => item.spec.name === 'gmail_search')
    : settings.apple?.on === true ? appleTools(true).find((item) => item.spec.name === 'mail_search') : undefined;
  if (!tool) return [];
  const input = useGmail ? { query: `newer_than:180d ${address}`, max: 3 } : { query: address, days: 180 };
  const outcome = await tool.run(input, { ticId, via: 'routine', private: true });
  if (outcome.failed) return [];
  return outcome.text.split('\n').map((line) => line.trim()).filter((line) => line.length > 0).slice(0, 3).map((line) => line.slice(0, 240));
}

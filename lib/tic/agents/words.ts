/**
 * Plain words for what an agent uses and when it runs. The screen never shows a tool's internal name or a 24-hour time
 * code; it says "Send email with Gmail" and "Mondays at 9:00".
 */

const TOOL_WORDS: Record<string, string> = {
  gmail_send: 'Send email with Gmail',
  gmail_search: 'Search email in Gmail',
  mail_send: 'Send email with Mail',
  mail_search: 'Search email in Mail',
  gcal_events: 'Read calendar events',
  calendar_events: 'Read calendar events',
  gcal_add: 'Add calendar events',
  list_tasks: 'Read your tasks',
  list_memory: 'Read what Tic remembers',
  list_projects: 'Read your projects',
  tell_person: 'Message you',
  fetch_page: 'Read a web page',
  handled_add: 'Note what it has handled',
  handled_list: 'Read what it has handled',
};

/** A tool's name in plain words. Unknown tools are shown with their separators turned into spaces, never as code. */
export function toolWords(name: string): string {
  return TOOL_WORDS[name] ?? name.replace(/[._-]+/g, ' ').replace(/^\w/, (letter) => letter.toUpperCase());
}

const DAY_WORDS: Record<string, string> = { sun: 'Sundays', mon: 'Mondays', tue: 'Tuesdays', wed: 'Wednesdays', thu: 'Thursdays', fri: 'Fridays', sat: 'Saturdays' };
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** "09:00" as "9:00", "17:30" as "5:30 pm", so the time reads the way people say it. */
export function clockWords(time: string): string {
  const [h = 0, m = 0] = time.split(':').map(Number);
  const hour12 = h % 12 === 0 ? 12 : h % 12;
  const minute = String(m).padStart(2, '0');
  return h < 12 ? `${hour12}:${minute} am` : `${hour12}:${minute} pm`;
}

/** One start in plain words. An unreadable one is returned as it was, so it is never silently changed. */
export function startWords(start: string): string {
  if (start === 'asked') return 'Only when you ask';
  const daily = /^daily (\d{2}:\d{2})$/.exec(start);
  if (daily) return `Every day at ${clockWords(daily[1] as string)}`;
  const weekdays = /^weekdays (\d{2}:\d{2})$/.exec(start);
  if (weekdays) return `Weekdays at ${clockWords(weekdays[1] as string)}`;
  const weekly = /^weekly (?:((?:mon|tue|wed|thu|fri|sat|sun)(?:,(?:mon|tue|wed|thu|fri|sat|sun))*) )?(\d{2}:\d{2})$/.exec(start);
  if (weekly) {
    const days = weekly[1] ? weekly[1].split(',').map((day) => DAY_WORDS[day] as string) : ['Mondays'];
    const list = days.length === 1 ? days[0] as string : `${days.slice(0, -1).join(', ')} and ${days.at(-1)}`;
    return `${list} at ${clockWords(weekly[2] as string)}`;
  }
  const every = /^every (\d{1,3}) hours?$/.exec(start);
  if (every) return Number(every[1]) === 1 ? 'Every hour' : `Every ${every[1]} hours`;
  const minutes = /^every (\d{1,4}) minutes?$/.exec(start);
  if (minutes) return `Every ${minutes[1]} minutes`;
  const once = /^once (\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})$/.exec(start);
  if (once) {
    const month = MONTHS[Number(once[2]) - 1];
    return `Once on ${Number(once[3])} ${month} ${once[1]} at ${clockWords(once[4] as string)}`;
  }
  if (start.startsWith('watch ')) return `When ${start.slice(6)} changes`;
  if (start.startsWith('message ')) return `When a message comes in on ${start.slice(8)}`;
  return start;
}

/** The never-list as one sentence: lower-case items joined by commas, capital only at the start of the sentence. */
export function neverSentence(items: readonly string[]): string {
  const body = items.map((item) => item.charAt(0).toLowerCase() + item.slice(1)).join(', ');
  return `Never ${body}.`.replace(/^Never /, 'Never ');
}

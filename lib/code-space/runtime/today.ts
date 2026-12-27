/**
 * A model only knows dates up to its training, and writes one of those when it needs today's. Last in the system prompt, so
 * the part before it stays the same from day to day and a provider can go on caching it.
 */
export function withToday(systemPrompt: string, now = new Date()): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const day = new Intl.DateTimeFormat('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(now);
  const iso = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
  return `${systemPrompt}\n\nToday is ${day} (${iso}), time zone ${zone}.`;
}

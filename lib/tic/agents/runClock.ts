import { currentOccurrence } from './occurrence';

/**
 * Tells a scheduled run what time this run is. A run started by the scheduler carries its own time
 * (its occurrence); without it a model can repeat the time it saw in earlier notes. Outside a scheduled run the words are unchanged.
 */
export function withRunClock(words: string): string {
  const at = currentOccurrence();
  if (at === undefined) return words;
  const shown = new Date(at).toLocaleString('en-AU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `${words}\n\nThis run is at ${shown}. Use this time, not a time you remember.`;
}

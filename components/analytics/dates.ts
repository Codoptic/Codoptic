export const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A day as the reader sees it: "29 Dec", or "29 Dec 2025" when the year is asked for. Days are plain calendar dates, so no time zone shifts them. */
export function dayWords(day: string, withYear: boolean): string {
  const date = Number(day.slice(8, 10));
  const month = MONTHS[Number(day.slice(5, 7)) - 1] ?? '';
  return withYear ? `${date} ${month} ${day.slice(0, 4)}` : `${date} ${month}`;
}

/** A span of days in words. The years are shown only when the span crosses a year: "29 Dec 2025 to 28 Dec 2026", "4 Mar to 28 Dec". */
export function spanWords(first: string | undefined, last: string | undefined): string {
  if (!first || !last) return '';
  const crosses = first.slice(0, 4) !== last.slice(0, 4);
  return `${dayWords(first, crosses)} to ${dayWords(last, crosses)}`;
}

/** The months a span covers, short: "Dec" for one month, "Dec–Mar" across months. Used for a district's name in a picture. */
export function monthSpan(first: string | undefined, last: string | undefined): string {
  if (!first || !last) return '';
  const a = MONTHS[Number(first.slice(5, 7)) - 1] ?? '';
  const b = MONTHS[Number(last.slice(5, 7)) - 1] ?? '';
  return a === b ? a : `${a}–${b}`;
}

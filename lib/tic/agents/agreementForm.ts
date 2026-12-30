/**
 * The form that puts an agreement request in the message box, as pure rules: which people, which daily count and which
 * last day are allowed, and the words it writes. The engine checks the same limits again when the request is made.
 */
import { addDays, dayKeyIn, labelOfKey, MAX_AGREEMENT_DAYS, DEFAULT_AGREEMENT_DAYS } from './agreementEnd';

export const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const KEY = /^\d{4}-\d{2}-\d{2}$/;

/** The last day a new form starts with: 30 days on from today, in the person’s zone. */
export function defaultUntil(now: number, zone: string): string {
  return addDays(dayKeyIn(now, zone), DEFAULT_AGREEMENT_DAYS);
}

/** Words from the form, as addresses. Commas, semicolons and spaces all separate them. */
export function addressesOf(text: string): string[] {
  return text.split(/[\s,;]+/).map((item) => item.trim()).filter(Boolean);
}

export interface FormInput {
  name: string;
  addresses: string;
  daily: number;
  until: string;
  now: number;
  zone: string;
  /** The most sends a day the engine accepts for this agent. */
  dailyMax: number;
}

export interface FormCheck {
  people: string[];
  /** One plain line per problem, in the order a person meets them. */
  problems: string[];
  /** The words for the message box, or '' while anything is wrong. */
  text: string;
  /** The earliest and latest last day the date field accepts, as YYYY-MM-DD. */
  earliest: string;
  latest: string;
}

/** Checks the form as the person types. Pure: the same answer for the same clock and zone. */
export function checkAgreementForm(input: FormInput): FormCheck {
  const today = dayKeyIn(input.now, input.zone);
  const earliest = today;
  const latest = addDays(today, MAX_AGREEMENT_DAYS);
  const problems: string[] = [];
  const people = addressesOf(input.addresses);
  if (!people.length) problems.push('Add at least one email address.');
  for (const address of people) {
    if (!ADDRESS.test(address)) problems.push(`“${address}” is not an email address. Check it, such as priya@example.com.`);
  }
  if (!Number.isInteger(input.daily) || input.daily < 1 || input.daily > input.dailyMax) {
    problems.push(input.dailyMax >= 1 ? `The daily count must be from 1 to ${input.dailyMax}.` : 'This agent may not email anyone a day yet.');
  }
  if (!KEY.test(input.until) || Number.isNaN(Date.parse(`${input.until}T00:00:00Z`))) {
    problems.push('Pick the last day it may email.');
  } else if (input.until < earliest) {
    problems.push('The last day cannot be in the past. Pick today or later.');
  } else if (input.until > latest) {
    problems.push(`The longest agreement is ${MAX_AGREEMENT_DAYS} days. Pick a day on or before ${labelOfKey(latest)}.`);
  }
  const text = problems.length ? '' : agreeWords(input.name, people, input.daily, input.until);
  return { people, problems, text, earliest, latest };
}

/** Said beside the agreement button when the agent has no daily count to agree: there is no one it could email yet. */
export const NO_SENDING_WORDS = 'It cannot email anyone yet, so there is nothing to agree to. Ask Tic in chat to let it email someone.';

/** The words the form puts in the message box. The last day is the ISO date the engine reads; the card names it in words. */
export function agreeWords(name: string, people: readonly string[], daily: number, until: string): string {
  return `Agree that ${name} may email ${people.join(', ')}, up to ${daily} a day, until ${until}.`;
}

/** Whether the server choice differs from what is saved, whatever the order. */
export function serversChanged(saved: readonly string[], picked: readonly string[]): boolean {
  const a = [...new Set(saved)].sort();
  const b = [...new Set(picked)].sort();
  return a.length !== b.length || a.some((name, index) => name !== b[index]);
}

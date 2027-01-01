/**
 * What the Google card says, from the status the Mac route answers. Pure, so the card, the sheet and the tests read the same rule.
 * Browser code may import this file: it uses no server module.
 *
 * The order is the order of what a person must do first: set up, wait, check, sign in again, then the smaller warnings.
 */
import { APPS, GOOGLE_APPS, type AppId } from './scopes';

export type GoogleCardState = 'not_set_up' | 'waiting' | 'unreachable' | 'ended' | 'signed_out' | 'needs_sign_in' | 'seven_days' | 'connected';

export interface GoogleCardInput {
  configured: boolean;
  connected: boolean;
  ended?: boolean;
  mayEnd?: boolean;
  email?: string;
  /** A sign-in is waiting in the browser (this window started it). */
  waiting?: boolean;
  /** The last check could not reach Google. */
  unreachable?: boolean;
  needsSignIn?: readonly AppId[];
}

export const CARD_WORDS: Record<GoogleCardState, { word: string; tone: 'good' | 'warn' | 'danger' | 'quiet' | 'accent' }> = {
  not_set_up: { word: 'Needs set-up', tone: 'quiet' },
  waiting: { word: 'Waiting for Google', tone: 'accent' },
  unreachable: { word: 'Google could not be reached', tone: 'danger' },
  ended: { word: 'Google ended the sign-in. Sign in again.', tone: 'danger' },
  signed_out: { word: 'Not signed in', tone: 'warn' },
  needs_sign_in: { word: 'Needs a new sign-in', tone: 'warn' },
  seven_days: { word: 'Sign-in is seven days old. Google may end it.', tone: 'warn' },
  connected: { word: 'Signed in', tone: 'good' },
};

export function cardState(input: GoogleCardInput): GoogleCardState {
  if (!input.configured) return 'not_set_up';
  if (input.waiting) return 'waiting';
  if (input.unreachable) return 'unreachable';
  if (input.ended) return 'ended';
  if (!input.connected) return 'signed_out';
  if ((input.needsSignIn?.length ?? 0) > 0) return 'needs_sign_in';
  if (input.mayEnd) return 'seven_days';
  return 'connected';
}

/** The line under the card's title. A connected card names whose account it is; an app needing a sign-in names the apps. */
export function cardLine(input: GoogleCardInput): string {
  const state = cardState(input);
  if (state === 'connected') return input.email ? `Signed in as ${input.email}` : CARD_WORDS.connected.word;
  if (state === 'needs_sign_in') return `${(input.needsSignIn ?? []).map((app) => GOOGLE_APPS[app].label).join(', ')}: sign in again to allow it`;
  return CARD_WORDS[state].word;
}

/** The apps switched on, as labels for the card: "Gmail, Calendar, Drive". */
export function appLabels(apps: readonly AppId[]): string {
  return APPS.filter((app) => apps.includes(app)).map((app) => GOOGLE_APPS[app].label).join(', ');
}

/**
 * The hint under one app's switch on the sheet. Before anyone has signed in nothing is "needing a new sign-in": that is said only once
 * the person is signed in and Google has not yet allowed this app (V5_E point 4).
 */
export function appHint(input: { connected: boolean; needsSignIn?: readonly AppId[] }, app: AppId, plain: string | undefined): string | undefined {
  return input.connected && input.needsSignIn?.includes(app) === true ? 'Needs a new sign-in: sign in again to allow it.' : plain;
}

/** Who uses Google, for the card's "Used by" line. Nothing is said before anyone has signed in (V5_E point 4). */
export function usedByWords(input: { connected: boolean; tic: boolean; code: boolean }): string | undefined {
  if (!input.connected) return undefined;
  const who = [input.tic && 'Tic', input.code && 'Code'].filter(Boolean).join(' / ');
  return who || undefined;
}

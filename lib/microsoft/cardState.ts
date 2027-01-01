/**
 * What the Microsoft 365 card says, from the status the Mac route answers. Pure, so the card, the sheet and the tests read one rule.
 * Browser code may import this file: it uses no server module. The order is the order of what a person must do first.
 */
import { APPS, MICROSOFT_APPS, type MicrosoftAppId } from './scopes';

export type MicrosoftCardState = 'not_set_up' | 'waiting' | 'ended' | 'failed' | 'signed_out' | 'needs_sign_in' | 'connected';

export interface MicrosoftCardInput {
  configured: boolean;
  connected: boolean;
  ended?: boolean;
  /** The words of the last sign-in that failed, if none has succeeded or started since. */
  lastFailure?: string;
  /** A sign-in is waiting in the browser (this window started it). */
  waiting?: boolean;
  account?: string;
  needsSignIn?: readonly MicrosoftAppId[];
}

/** Said on the card and in the sheet until the owner connects a real account. Built and tested against a stand-in only. */
/** The card's own line; the sheet says what that means. */
export const NOT_TRIED_SHORT = 'Not tried with a real account yet.';
export const NOT_TRIED = `${NOT_TRIED_SHORT} The tools are built and tested against a stand-in; no work account has been connected.`;

export const CARD_WORDS: Record<MicrosoftCardState, { word: string; tone: 'good' | 'warn' | 'danger' | 'quiet' | 'accent' }> = {
  not_set_up: { word: 'Needs set-up', tone: 'quiet' },
  waiting: { word: 'Waiting for Microsoft', tone: 'accent' },
  ended: { word: 'Microsoft ended the sign-in. Sign in again.', tone: 'danger' },
  failed: { word: 'The last sign-in did not work', tone: 'danger' },
  signed_out: { word: 'Not signed in', tone: 'warn' },
  needs_sign_in: { word: 'Needs a new sign-in', tone: 'warn' },
  connected: { word: 'Signed in', tone: 'good' },
};

export function cardState(input: MicrosoftCardInput): MicrosoftCardState {
  if (!input.configured) return 'not_set_up';
  if (input.waiting) return 'waiting';
  if (input.ended) return 'ended';
  if (!input.connected && input.lastFailure) return 'failed';
  if (!input.connected) return 'signed_out';
  if ((input.needsSignIn?.length ?? 0) > 0) return 'needs_sign_in';
  return 'connected';
}

/** The line under the card's title. A connected card names whose account it is; an app needing a sign-in names the apps. */
export function cardLine(input: MicrosoftCardInput): string {
  const state = cardState(input);
  if (state === 'connected') return input.account ? `Signed in as ${input.account}` : CARD_WORDS.connected.word;
  if (state === 'needs_sign_in') return `${(input.needsSignIn ?? []).map((app) => MICROSOFT_APPS[app].label).join(', ')}: sign in again to allow it`;
  return CARD_WORDS[state].word;
}

/** The apps switched on, as labels for the card: "Outlook mail, Outlook calendar". */
export function appLabels(apps: readonly MicrosoftAppId[]): string {
  return APPS.filter((app) => apps.includes(app)).map((app) => MICROSOFT_APPS[app].label).join(', ');
}

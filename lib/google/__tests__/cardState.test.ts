import { describe, expect, it } from 'vitest';
import { appLabels, cardLine, cardState } from '../cardState';

const base = { configured: true, connected: true, email: 'someone@example.com' };

describe('what the Google card says', () => {
  it('no client saved: needs set-up, whatever else is true', () => {
    expect(cardState({ configured: false, connected: false })).toBe('not_set_up');
    expect(cardState({ configured: false, connected: true, ended: true })).toBe('not_set_up');
  });

  it('client saved but not signed in: signed out', () => {
    expect(cardState({ configured: true, connected: false })).toBe('signed_out');
  });

  it('a sign-in started in this window waits for the browser', () => {
    expect(cardState({ ...base, connected: false, waiting: true })).toBe('waiting');
  });

  it('a failed check says Google could not be reached and keeps the sign-in', () => {
    expect(cardState({ ...base, unreachable: true })).toBe('unreachable');
  });

  it('Google ended the sign-in: ended, with the words to sign in again', () => {
    expect(cardState({ configured: true, connected: false, ended: true })).toBe('ended');
    expect(cardLine({ configured: true, connected: false, ended: true })).toContain('Sign in again');
  });

  it('one app switched on that Google has not granted: that app is named', () => {
    expect(cardState({ ...base, needsSignIn: ['docs'] })).toBe('needs_sign_in');
    expect(cardLine({ ...base, needsSignIn: ['docs', 'sheets'] })).toBe('Docs, Sheets: sign in again to allow it');
  });

  it('a sign-in seven days old says Google may end it', () => {
    expect(cardState({ ...base, mayEnd: true })).toBe('seven_days');
  });

  it('connected names the account', () => {
    expect(cardState(base)).toBe('connected');
    expect(cardLine(base)).toBe('Signed in as someone@example.com');
  });

  it('the app labels follow the order of the switches, not the order given', () => {
    expect(appLabels(['sheets', 'gmail'])).toBe('Gmail, Sheets');
  });
});

import { describe, expect, it } from 'vitest';
import { NOT_TRIED, cardLine, cardState } from '../cardState';

describe('what the Microsoft 365 card says', () => {
  it('a card with no client saved needs set-up, whatever else is true', () => {
    expect(cardState({ configured: false, connected: true })).toBe('not_set_up');
  });

  it('a failed sign-in is named as failed, not as signed out, and is kept until a sign-in works', () => {
    expect(cardState({ configured: true, connected: false, lastFailure: 'Microsoft 365 did not finish the sign-in.' })).toBe('failed');
    expect(cardState({ configured: true, connected: false })).toBe('signed_out');
    expect(cardState({ configured: true, connected: true, lastFailure: 'old' })).toBe('connected');
  });

  it('an app that needs a new sign-in names the app, in its own words', () => {
    expect(cardLine({ configured: true, connected: true, needsSignIn: ['calendar'] })).toBe('Outlook calendar: sign in again to allow it');
  });

  it('the card always says the tools were not tried with a real account', () => {
    expect(NOT_TRIED).toMatch(/Not tried with a real account yet/);
  });
});

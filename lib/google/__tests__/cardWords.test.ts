/** V5_E point 4: nobody signed in yet must not read "Needs a new sign-in" or "Used by"; an app needs a new sign-in only once signed in. */
import { describe, expect, it } from 'vitest';
import { appHint, usedByWords } from '../cardState';

describe('the app hint on the sheet', () => {
  it('does not say "Needs a new sign-in" before anyone has signed in', () => {
    expect(appHint({ connected: false, needsSignIn: ['gmail', 'sheets'] }, 'gmail', 'Reads Gmail.')).toBe('Reads Gmail.');
  });

  it('says it once signed in, for an app whose new scope Google has not allowed yet', () => {
    expect(appHint({ connected: true, needsSignIn: ['sheets'] }, 'sheets', 'Reads Sheets.')).toBe('Needs a new sign-in: sign in again to allow it.');
    expect(appHint({ connected: true, needsSignIn: ['sheets'] }, 'gmail', 'Reads Gmail.')).toBe('Reads Gmail.');
  });
});

describe('"Used by" on the card', () => {
  it('is not shown before anyone has signed in', () => {
    expect(usedByWords({ connected: false, tic: true, code: true })).toBeUndefined();
  });

  it('names Tic and Code once signed in', () => {
    expect(usedByWords({ connected: true, tic: true, code: true })).toBe('Tic / Code');
    expect(usedByWords({ connected: true, tic: false, code: true })).toBe('Code');
    expect(usedByWords({ connected: true, tic: false, code: false })).toBeUndefined();
  });
});

/** V5_E point 2: a claim that a file was made is read (made, deck, presentation, spreadsheet), and a reply about a switched-off file tells the person where the switch is. */
import { describe, expect, it } from 'vitest';
import { claimsAction, correctionWords, type ClaimContext } from '../claimCheck';

const NONE: ClaimContext = { readOnly: false, asked: '', attempted: false };

describe('a claim that a file was made is read', () => {
  it.each([
    'I have made a Google slide deck called Q1 Plan.',
    'The presentation has been created.',
    'I made the spreadsheet and added the rows.',
  ])('is a claim: %s', (reply) => {
    expect(claimsAction(reply, NONE)).toBe(true);
  });
});

describe('when making files is switched off, the correction says where the switch is', () => {
  it('names "Make and edit files" and the Plugins page', () => {
    const words = correctionWords({ waiting: false, failed: false, filesOff: true });
    expect(words).toContain('Make and edit files');
    expect(words).toContain('Plugins page');
  });

  it('keeps the plain correction when the switch is on', () => {
    expect(correctionWords({ waiting: false, failed: false })).toBe('Correction: that did not happen. No action was taken in this reply.');
  });
});

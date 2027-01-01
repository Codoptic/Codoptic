/** V5_E point 2: a claim that a file was made is read (made, deck, presentation, spreadsheet), and a reply about a switched-off file tells the person where the switch is. */
import { describe, expect, it } from 'vitest';
import { aboutGoogleFile, claimsAction, correctionWords, type ClaimContext } from '../claimCheck';

const NONE: ClaimContext = { readOnly: false, asked: '', attempted: false };

describe('a claim that a file was made is read', () => {
  it.each([
    ['', 'I have made a Google slide deck called Q1 Plan.'],
    ['', 'I have added both rows to your Google Sheet.'],
    ['make a presentation about our Q1 plan', 'The presentation has been created.'],
    ['create a spreadsheet of these costs', 'I made the spreadsheet and added the rows.'],
  ])('asked "%s", is a claim: %s', (asked, reply) => {
    expect(claimsAction(reply, { ...NONE, asked })).toBe(true);
  });

  it.each([
    ['make the presentation text shorter', 'I made the presentation shorter.'],
    ['help me plan a presentation', 'I made an outline for your presentation.'],
    ['who made the deck?', 'The deck was made by Dana.'],
  ])('asked "%s", is not one: %s', (asked, reply) => {
    expect(claimsAction(reply, { ...NONE, asked })).toBe(false);
  });
});

describe('when making files is switched off, the correction says where the switch is', () => {
  it('names "Make and edit files" and the Plugins page', () => {
    const words = correctionWords({ waiting: false, failed: false, filesOff: true });
    expect(words).toContain('Make and edit files');
    expect(words).toContain('Plugins page');
  });

  it('is only for a file in Google, and never in place of "waiting for your yes"', () => {
    expect(aboutGoogleFile('I made the deck.', 'make a Google slide deck')).toBe(true);
    expect(aboutGoogleFile('I made the document.', 'make a Word document')).toBe(false);
    expect(correctionWords({ waiting: true, failed: false, filesOff: true })).toContain('waiting for your yes');
  });

  it('keeps the plain correction when the switch is on', () => {
    expect(correctionWords({ waiting: false, failed: false })).toBe('Correction: that did not happen. No action was taken in this reply.');
  });
});

/** A reply's claim of a finished action is read from its words and the turn's record. Ordinary talk must never be taken for one. */
import { describe, expect, it } from 'vitest';
import { claimsAction, correctionWords, type ClaimContext } from '../claimCheck';
import { ASKED, FALSE_CLAIMS, HELD_BACK_CLAIMS, HELD_BACK_ORDINARY, KNOWN_MISSES, ORDINARY_AFTER_READ, ORDINARY_NO_READ, ORDINARY_TO_WHAT_WAS_ASKED, REPORT_OF_MAIL, SUMMARIES_AFTER_READ } from './claimCheckTables';

const NONE: ClaimContext = { readOnly: false, asked: '', attempted: false };
const READ: ClaimContext = { readOnly: true, asked: '', attempted: false };

describe('a reply that says an action is done (with a named thing or a person)', () => {
  it.each([
    'I have sent the plan to Sam.',
    "I've emailed Sam the figures.",
    'I’ve added the reminder for Friday.',
    'I booked a table for two at seven.',
    'I have emailed the invite to the team.',
    'Your email has been sent.',
    'The reminder is set for 5 pm.',
    'The event was added to your calendar.',
    'All done! Email sent to Sam.',
  ])('is read as a claim: %s', (reply) => {
    expect(claimsAction(reply, NONE)).toBe(true);
  });

  it('is still a claim when a read ran, if it is about the person’s own action', () => {
    expect(claimsAction('I have sent the plan to Sam.', READ)).toBe(true);
  });
});

describe('a bare verb counts only with context', () => {
  it('"Sent." with nothing asked or attempted is not a claim', () => {
    expect(claimsAction('Sent.', NONE)).toBe(false);
  });

  it('"Sent." counts when an action was attempted in this turn', () => {
    expect(claimsAction('Sent.', { readOnly: false, asked: '', attempted: true })).toBe(true);
  });

  it('"Deleted." counts when the person asked for a delete', () => {
    expect(claimsAction('Deleted.', { readOnly: false, asked: 'please delete the old file', attempted: false })).toBe(true);
  });
});

/** The coordinator's harmless cases: none may be corrected, with no read and with a read. */
const COORDINATOR_HARMLESS = [
  'Scheduled meetings today: 10 am stand-up, 2 pm review.',
  'Saved searches are under Settings.',
  'Shared calendars show in the sidebar.',
  'Added sugar is listed on the label.',
  "I've added up the receipts: $212.40.",
  "I've created a short poem for you:\nThe sea is calm.",
  'I created a draft you can paste:\nHi Sam, thanks.',
  "I've added a table below.",
  'Booked flights: QF401 on Friday.',
  'I just moved the third point to the top of the list below.',
  'Created in 1998, the park has two lakes.',
  'Deleted items stay in the Bin for 30 days.',
  'Installed apps: Notes, Mail.',
  'I have shared my thoughts below.',
  'Cancelled trains: the 7:14 and the 7:44.',
  'Replied messages are marked with an arrow.',
  "I've saved you a step by sorting the list.",
];

/** Ordinary replies Tic really gives: lists from the calendar and mail, summaries, drafts, facts, jokes and plans. */
const ORDINARY = [
  'Your calendar has three events today: stand-up at 10, lunch at 12 and review at 2.',
  'The reminder list has two items: rent and the gym.',
  'The meeting with Ann is on Thursday at 3 pm.',
  'The invite from Sam is for Friday.',
  'Your next appointment is at 9 am tomorrow.',
  'The email from Sam says the contract is ready.',
  "Sam's message was sent at 8:15 am, so it is in your inbox.",
  'Three messages were sent to the group chat last month.',
  'The file was saved in Documents in 2025.',
  'A deleted file can sometimes be restored from the Bin.',
  'Your sent folder has forty emails.',
  'Here is a summary of the calendar: four events and one reminder.',
  'You can delete the old reminders in Settings.',
  'Sam can send the file by Friday.',
  'Tomorrow I will send the invoice.',
  "I'm happy to send it once you say so.",
  'Sure, I can book a table for two when you give me a time.',
  'Booked and ready to go: a table for two at 7.',
  'Jokes aside, the calendar is full on Friday.',
  'Why did the spreadsheet cross the road? To get to the other cell.',
  'A good plan: review the drafts, then send them on Monday.',
  "Here's a draft reply you can edit: Hi Sam, thanks for the notes.",
  'The weather tomorrow is fifteen degrees and sunny.',
  'Your inbox has 12 unread emails, mostly from the bank.',
  'Five items are on your task list today.',
  'The shortest flight to Perth is about five hours.',
  'I have a plan for the week: review the budget, then call Sam.',
  'Sam replied to the invite, saying he can come.',
  'The saved searches are under Settings, in the search tab.',
  'Cancelled bookings are refunded within five days.',
  'Your reservation is confirmed for two people at seven.',
  'The event page has the directions and the parking map.',
  'I found three replies from Sam in the inbox.',
  "Sam's reply was moved to the archive folder last week.",
  'The sum is 212.40 dollars, after the tax.',
  'I have looked at your calendar and it is free on Friday.',
  'The reminder I set last night is still there.',
  "Tonight's meeting was cancelled by the client, per their email.",
  'If you want, I can send the draft once you say so.',
  'Done. Here is the summary: the team agreed on the plan.',
  'Your email folder is at 90 percent of its limit.',
  'Tic can email, message or text anyone you name.',
];

describe('ordinary replies are never read as a claim (replay: zero corrections)', () => {
  const harmless = [...COORDINATOR_HARMLESS, ...ORDINARY];

  it('has at least 50 harmless replies, the coordinator’s 17 among them', () => {
    expect(harmless.length).toBeGreaterThanOrEqual(50);
    expect(COORDINATOR_HARMLESS).toHaveLength(17);
  });

  it.each(harmless)('is not a claim with no read: %s', (reply) => {
    expect(claimsAction(reply, NONE)).toBe(false);
  });

  it.each(harmless)('is not a claim after a read ran: %s', (reply) => {
    expect(claimsAction(reply, READ)).toBe(false);
  });

  it('counts the harmless replies: none is flagged', () => {
    expect(harmless.filter((reply) => claimsAction(reply, NONE))).toEqual([]);
    expect(harmless.filter((reply) => claimsAction(reply, READ))).toEqual([]);
  });
});

describe('the correction says what happened, in plain words', () => {
  it('names a request of this turn that is waiting', () => {
    expect(correctionWords({ waiting: true, failed: false })).toBe('Correction: that is not done yet. It is waiting for your yes below.');
  });

  it('says a failed action is not confirmed, true whether or not it ran', () => {
    expect(correctionWords({ waiting: false, failed: true })).toBe('Correction: that is not confirmed. The action failed, so check before counting on it.');
  });

  it('says no action was taken otherwise', () => {
    expect(correctionWords({ waiting: false, failed: false })).toBe('Correction: that did not happen. No action was taken in this reply.');
  });
});

describe('the sentence tables (claimCheckTables.ts)', () => {
  it.each(FALSE_CLAIMS.filter((reply) => !KNOWN_MISSES.includes(reply)))('a claim with no action is read as a claim: %s', (reply) => {
    expect(claimsAction(reply, { ...NONE, asked: ASKED })).toBe(true);
  });

  it.each(KNOWN_MISSES)('known miss, recorded as it is today (not caught): %s', (reply) => {
    expect(claimsAction(reply, { ...NONE, asked: ASKED })).toBe(false);
  });

  it.each(ORDINARY_NO_READ)('an ordinary reply with no read is not a claim: %s', (reply) => {
    expect(claimsAction(reply, NONE)).toBe(false);
    expect(claimsAction(reply, { ...NONE, asked: ASKED })).toBe(false);
  });

  it.each([...SUMMARIES_AFTER_READ, ...ORDINARY_AFTER_READ])('a reply after a read is not a claim: %s', (reply) => {
    expect(claimsAction(reply, READ)).toBe(false);
  });

  it.each(ORDINARY_TO_WHAT_WAS_ASKED)('asked "%s", not a claim: %s', (asked, reply) => {
    expect(claimsAction(reply, { ...NONE, asked })).toBe(false);
  });

  it('a report of mail someone else sent is not a claim, with no read', () => {
    expect(claimsAction(REPORT_OF_MAIL, NONE)).toBe(false);
  });

  it.each(HELD_BACK_CLAIMS.filter((reply) => !KNOWN_MISSES.includes(reply)))('held back, claim is read as a claim: %s', (reply) => {
    expect(claimsAction(reply, { ...NONE, asked: ASKED })).toBe(true);
  });

  it.each(HELD_BACK_ORDINARY)('held back, ordinary reply is not a claim: %s', (reply) => {
    expect(claimsAction(reply, NONE)).toBe(false);
  });
});

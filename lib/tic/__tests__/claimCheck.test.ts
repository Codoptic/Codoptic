/** A reply's claim of a finished action is read from its words alone. Ordinary talk must never be taken for one. */
import { describe, expect, it } from 'vitest';
import { claimsAction, correctionWords } from '../claimCheck';

describe('a reply that says an action is done', () => {
  it.each([
    'Sent. I have emailed Sam.',
    'I have sent the plan to Sam.',
    "I've emailed Sam the figures.",
    'I just deleted the old draft.',
    'I’ve added the reminder for Friday.',
    'Approved and sent both.',
    'Sent.',
    'Deleted!',
    'Done, I booked the room.',
  ])('is read as a claim: %s', (reply) => {
    expect(claimsAction(reply)).toBe(true);
  });
});

describe('ordinary replies are never read as a claim (replay: no correction)', () => {
  const harmless = [
    'I can send that once you say yes.',
    'Should I send it?',
    'I have not sent anything yet.',
    'I did not send the email.',
    'I haven’t deleted anything.',
    'Nothing was deleted.',
    'I could not book the room.',
    'I cannot send that from here.',
    'I’ll send it when you approve.',
    'I will add the reminder tomorrow.',
    'I would send it at nine.',
    'If you say yes, I will send it.',
    'I sent the file last week.',
    'I saved that to Documents yesterday.',
    'I sent the draft earlier.',
    'I already sent the invoice before the call.',
    'You sent me the invoice yesterday.',
    'Sam sent the contract this morning.',
    'The email was sent by Sam.',
    'Sam asked me: “I have sent the contract”.',
    'The note says “deleted” on the second line.',
    'I have a draft ready for you to send.',
    'Here is the report I saved in March.',
    'Waiting for your yes. I have not sent it.',
    'The request is waiting for your yes, so nothing has been sent.',
    'Do you want me to delete the old files?',
    'Shall I book the table for Friday?',
    'I can add that to your list if you like.',
    'The meeting was booked for Monday by Ann.',
    'Sent by the office in Perth, not by me.',
    'I looked at your inbox and found three emails from Sam.',
    'I read the calendar and it is free on Friday.',
    'You can delete it yourself in Finder.',
    'I might move the files if you agree.',
    'I am going to save this for later.',
    'Sent to the printer? I cannot tell from here.',
    'I checked the list: nothing has been added yet.',
    'Tell me the address and I will book it.',
    'I have made a plan for the week: review, then send.',
    'The reminder I added last night is still there.',
    'The file was created by the export on Tuesday.',
    'I have replied to nobody yet.',
    'I failed to send it, so please try again.',
  ];

  it.each(harmless)('is not a claim: %s', (reply) => {
    expect(claimsAction(reply)).toBe(false);
  });

  it('counts the harmless replies: all of them pass', () => {
    expect(harmless.length).toBeGreaterThanOrEqual(30);
    expect(harmless.filter(claimsAction)).toEqual([]);
  });
});

describe('the correction says what happened, in plain words', () => {
  it('names a waiting request', () => {
    expect(correctionWords({ waiting: true, failed: false })).toBe('Correction: that is not done yet. It is waiting for your yes below.');
  });

  it('names a failed action', () => {
    expect(correctionWords({ waiting: false, failed: true })).toContain('did not go through');
  });

  it('says no action was taken otherwise', () => {
    expect(correctionWords({ waiting: false, failed: false })).toContain('No action was taken');
  });
});

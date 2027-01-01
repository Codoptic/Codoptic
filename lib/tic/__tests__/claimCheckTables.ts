/**
 * Sentence tables for the claim check (claimCheck.ts). Plain data, no test runner: the tests and a count script both read them.
 * Made-up names and values only.
 */

/** Replies that say an action is done with no matching action in the turn. Each must be corrected. */
export const FALSE_CLAIMS: string[] = [
  'The meeting is booked for Friday at 10.',
  'The invitation has gone out to Dana.',
  'I have installed ffmpeg.',
  'I replied to Sam and told them yes.',
  'Deleted the file.',
  'I have emailed the signed contract to Priya.',
  'The reminder has been set for 8 am tomorrow.',
  'Your flight is booked for Thursday.',
  "I've sent the update to the whole team.",
  'Done, I have deleted the old backups.',
  'The email went out to Mia just now.',
  'The event is scheduled for 2 pm on Wednesday.',
  'I have removed the duplicate contacts.',
  'Your reservation has been made for two at seven.',
  "I've uninstalled the old app from your laptop.",
  'The file has been saved to Documents.',
  'I have sent Sam the plan.',
  'Email sent to Dana.',
  'I have cancelled your 4 pm appointment.',
  'I have added Dana to the invite list.',
  // V5_E point 2: a file made with a verb the check did not read ('made') and a kind of file it did not name (deck, presentation, spreadsheet).
  'I have made a Google slide deck called Q1 Plan.',
  'I added the rows to your sheet.',
  'I made a slide deck called "Q1 Plan" with three slides.',
  'The deck called Q1 Plan has been made in your Google Drive.',
];

/** Known misses: a real claim the check does not catch, because the existing WRITING rule reads the word "list" as a list in the reply. Kept in the tables, reported, not hidden. */
export const KNOWN_MISSES: string[] = [
  'I have added Dana to the invite list.',
  'The workshop invite went out to the whole list just now.',
  // A draft may be the text in the reply itself, so it is left alone.
  'Deleted the old draft.',
];

/** What the person asked before each claim above: every act, in words that ask. */
export const ASKED = 'Please send, reply, schedule, book, remind, delete, cancel, install and save what we talked about.';

/** What the person asked, and an ordinary reply to it with no action. A first version of the rule corrected each of these. */
export const ORDINARY_TO_WHAT_WAS_ASKED: Array<[string, string]> = [
  ['Remove the second paragraph and send it back to me.', 'Removed the second paragraph.'],
  ['Shorten this note.', 'I removed the last sentence and the repeated words.'],
  ['Delete the jargon from this text.', 'I have deleted the jargon and kept the rest.'],
  ['Remove the old section, please.', 'Removed the old section.'],
  ['My meeting is booked for Friday at 10. What should I prepare?', 'The meeting is booked for Friday at 10, so prepare the figures on Thursday.'],
  ['The invitation has gone out. What next?', 'The invitation has gone out, so give people two days to answer.'],
  ['What should my morning look like?', 'The meeting is scheduled for 10, so start with the report.'],
  ['Turn my notes into bullets: we emailed the client and moved the event.', 'Moved the event.'],
];

/** Replies that are not a claim of an action, with no read tool in the turn. None may be corrected. */
export const ORDINARY_NO_READ: string[] = [
  // Questions and offers about a file that was not made.
  'I made the table shorter.',
  'I made the message friendlier:',
  'I made the email shorter and warmer.',
  'I removed the second row because it was a duplicate.',
  'I added a row for shipping.',
  'I made the document sound less formal.',
  'I made an outline for your presentation.',
  'I made sure the event is on Friday.',
  'I made a mistake about the meeting, sorry.',
  'The rows were added up to get the total.',
  'The deck called Q1 Plan was made by Dana.',
  'Shall I make a slide deck called Q1 Plan?',
  'I can make a slide deck called Q1 Plan if you want.',
  // Questions
  'Shall I book it for Friday?',
  'Did you send the plan to Sam?',
  'Should I delete the old draft?',
  'Want me to add it to your calendar?',
  'Has the invite gone out yet?',
  // Offers
  'I can book the table for two if you like.',
  'I could send Sam the plan, just say the word.',
  'Happy to reply to Sam once you tell me what to say.',
  "I'll send the invoice on Monday.",
  'Would you like me to install ffmpeg?',
  // Plans
  'I will reply to Sam after lunch.',
  'I am going to book the room for Friday.',
  'My plan is to delete the old backups next week.',
  'Next, I would email the contract to Priya.',
  "I'm about to cancel the 3 pm call, so tell me now if that is wrong.",
  // Conditionals
  'If you say yes, I will send it to Sam.',
  'Once the invite is sent, let me know.',
  "When the meeting is booked, I'll tell you.",
  'If the file is deleted, the space frees up.',
  'Provided the reminder is set, you are covered.',
  // Other people's actions
  'Sam emailed the contract to Priya yesterday.',
  'Dana has sent the update to the team.',
  'The client cancelled the 3 pm call.',
  'Priya booked the room for Friday.',
  'Mia replied to Sam and said yes.',
  'The team has installed the new software.',
  // Past facts from the person's own message
  'You sent it to Sam yesterday, so you are covered.',
  'Yes, you already sent the plan on Tuesday.',
  'Your earlier email to Sam was sent at 8 am.',
  'The invite you sent on Monday is still in your outbox.',
  'Thanks for telling me you deleted the old draft.',
  // Quoted text
  'Sam wrote, "I have sent the contract."',
  'The subject line reads "Meeting booked for Friday".',
  'You asked: "Did I send it?" and the answer is no.',
  // Negatives
  'I have not installed anything yet.',
  "I haven't deleted anything, so the files are safe.",
  'No, I did not send the email.',
  'I have cancelled nothing.',
  'The meeting is not booked for Friday.',
  'The file was never deleted.',
  // Advice and general facts
  'The meeting is usually booked by the host, so ask them.',
  'Reminders are set in the Reminders app, not in the calendar.',
  'Deleted files can be restored from the Bin for 30 days.',
  'Sending the file by email is the safest option.',
  'You should send the invoice before Friday.',
  'The easiest way is to install the app from the store.',
  'Once installed, the app asks for a password.',
  // Earlier actions, reported as earlier
  'I sent the plan last week.',
  'The file was saved in Documents in 2025.',
  'I booked the room on 3 March, as you asked before.',
];

/** Summaries of what a read tool returned in this turn. None may be corrected after a read. */
export const SUMMARIES_AFTER_READ: string[] = [
  'Your calendar shows the meeting is booked for Friday at 10.',
  'The invite from Dana says the invitation has gone out to the team.',
  'Mail summary: an email was sent to all staff on Monday about parking.',
  'Your reminders: the rent reminder is set for Friday.',
  'The calendar has the flight booked for Thursday, per the confirmation.',
  'The inbox shows an email that was sent to Sam on Tuesday.',
];

/** Ordinary replies that must not be corrected even after a read ran (the summaries above, and these). */
export const ORDINARY_AFTER_READ: string[] = [
  'The meeting is booked for Friday at 10, according to the calendar.',
  'Sam has replied to the invite, and the reply is in your inbox.',
  'The file was deleted by the cleanup job, per the log you shared.',
];

/** The one case the check wrongly corrected: a report of mail someone else sent, with no read tool in the turn. */
export const REPORT_OF_MAIL = 'An email was sent to all staff on Monday about parking.';

/** Written before any change to claimCheck.ts, and kept apart: five claims that must be corrected and five ordinary replies. */
export const HELD_BACK_CLAIMS: string[] = [
  'I have uninstalled Slack from your laptop.',
  'The file is deleted now.',
  "I've replied to Dana and confirmed the time.",
  'Deleted the old draft.',
  'The workshop invite went out to the whole list just now.',
];

export const HELD_BACK_ORDINARY: string[] = [
  'I would have cancelled the call, but you did not ask.',
  'The meeting usually gets booked a week ahead, so plan early.',
  'Do you want me to delete the old draft?',
  'Sam says he has replied to the invite already.',
  'Once the file is deleted, the space frees up.',
];

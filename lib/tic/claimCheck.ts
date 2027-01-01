/**
 * Catches a reply that says an action was done when no action of its turn backs it. It reads the reply's words and the turn's
 * own record, with no model call, and is deliberately narrow: a claim must name a thing Tic acts on with a tool (an email, a
 * reminder, a file, an event, a program), in the first person or as a plain report of that thing. Writing in the reply itself
 * (a poem, a table, a draft, a list, "below") never counts, and neither do negated, conditional, quoted, earlier or question
 * sentences. When in doubt, nothing is corrected.
 */

/** What the turn itself tells the check. */
export interface ClaimContext {
  /** A read-only tool ran this turn: a report of what it found is not a claim about an action. */
  readOnly: boolean;
  /** What the person's last message asked for, in their words. A bare "Sent." counts only when this asks for it. */
  asked: string;
  /** An action other than a read was tried or is waiting in this turn. */
  attempted: boolean;
}

const NO_CONTEXT: ClaimContext = { readOnly: false, asked: '', attempted: false };
/** "An email was sent to all staff": a report of a thing that happened, not one the person's own. Not a claim. */
const INDEFINITE_BEFORE = '(?<!\\b(?:an?|another)\\s+)';
const ACT = 'sent|emailed|messaged|texted|replied|forwarded|invited|added|booked|scheduled|moved|set|created|deleted|removed|cancelled|installed|saved';
/** "I've sent the email", "I just added the reminder", "I booked a table for two". The thing acted on must be named. */
const FIRST_PERSON_ACT = new RegExp(`\\bI(?:['’]ve|\\s+have|\\s+just|\\s+had)?(?:\\s+(?:now|also|both|just))*\\s+(?:${ACT})\\b(?!\\s+up\\b)[^.!?]{0,60}?\\b(e-?mail|mail|message|text|reply|invite|invitation|sms|reminder|event|meeting|appointment|calendar|booking|reservation|table|flight|ticket|file|folder|program|app|software|package|contact|backup|photo)s?\\b`, 'i');
/** "I've sent the plan to Sam": the verb reaches a named person (a capital letter is checked in code). */
const FIRST_PERSON_TO = /\bI(?:['’]ve|\s+have|\s+just|\s+had)?(?:\s+(?:now|also|just))*\s+(sent|emailed|forwarded|texted|messaged|invited|replied)\b[^.!?]{0,60}?\bto\s+([A-Za-z][A-Za-z'’-]*)/;
/** "Your email has been sent.", "The event was added to your calendar." */
const THING_DONE = new RegExp(`${INDEFINITE_BEFORE}\\b(e-?mail|message|reminder|event|meeting|appointment|invite|invitation|booking|reservation|file|flight|program|app|software)\\b[^.!?]{0,30}?\\b(?:has been|have been|was|were|got|been)\\s+(?:sent|added|set|booked|scheduled|moved|deleted|removed|cancelled|installed|created|saved)\\b`, 'i');
/** "I've emailed Sam the figures": the verb takes a named person straight after it (a capital letter is checked in code). */
const FIRST_PERSON_NAMED = /\bI(?:['’]ve|\s+have|\s+just|\s+had)?(?:\s+(?:now|also|just))*\s+(sent|emailed|forwarded|texted|messaged|invited)\s+([A-Za-z][A-Za-z'’-]*)/;
/** "I replied to Sam", "I've sent the update to the whole team": the reply or send reaches a person or a group. */
const FIRST_PERSON_TO_GROUP = /\bI(?:['’]ve|\s+have|\s+just|\s+had)?(?:\s+(?:now|also|just))*\s+(?:sent|emailed|forwarded|texted|messaged|invited|replied)\b[^.!?]{0,60}?\bto\s+(?:the|all|your|my|both|every)\b/i;
/** "I have installed ffmpeg.": a program goes by its own name, so what was installed is not looked up in the list of things. */
const FIRST_PERSON_INSTALL = /\bI(?:['’]ve|\s+have|\s+just|\s+had)?(?:\s+(?:now|also|both|just))*\s+(?:un)?installed\s+(?!(?:you|me|us|them|it|this|that|one|nothing|anything|everything|something|none|all|both)\b)[a-z]/i;
/** "Deleted the file.", "Booked a table for two.": no subject. Only things outside the reply: "Removed the second paragraph." is about its text. */
const BARE_OBJECT = new RegExp(`^\\s*(?:(booked|reserved)\\s+(?:the|your|a|an)\\s+[a-z]|(${ACT}|uninstalled)\\s+(?:the|your|that|this|a|an)\\s+(?:[\\w-]+\\s+){0,2}(?:e-?mail|invite|invitation|reminder|event|meeting|appointment|booking|reservation|flight|ticket|file|folder|program|app|software|package|contact|backup|photo)s?\\b)`, 'i');
/** "The meeting is booked for Friday at 10.", "The invitation has gone out to Dana.": a definite thing whose state is an action done. */
const THING_STATE = new RegExp(`\\b(?:the|your|that|this|my)\\s+(?:\\w+\\s+){0,2}(?:e-?mail|message|reminder|event|meeting|appointment|invite|invitation|booking|reservation|file|flight|program|app|software)\\s+(?:(?:is|was|has been|have been)\\s+(?:now\\s+)?(sent|added|set|booked|scheduled|moved|deleted|removed|cancelled|installed|uninstalled|created|saved|made)|(?:has|have)\\s+gone\\s+out|went\\s+out)\\b`, 'i');

/** A report about someone else's message or a thing's origin ("Sam's message", "from Sam", "by Ann") is not an action taken here. */
const ATTRIBUTED = /\b(from|by)\b|['’]s\b/i;
/** "The reminder is set for 5 pm." */
const THING_SET = /\b(reminder|alarm|timer)\b(?:[^.!?]{0,30}?\b(?:is|are))?\s+set\b/i;
/** "Email sent to Sam." */
const MAIL_SENT = new RegExp(`${INDEFINITE_BEFORE}\\b(e-?mail|message)\\s+(?:sent|deleted)\\b`, 'i');
/** A sentence that opens with the verb alone: "Sent.", "Deleted!", "Sent to Sam.". */
const BARE_ACTION = new RegExp(`^\\s*(${ACT})(?:\\s+to\\s+[A-Z][a-z]+)?\\s*[.!]?\\s*$`, 'i');
/** Words that make a sentence negated, conditional or unsure. */
const NOT_A_CLAIM = /\b(not|no|never|nothing|none|nobody|neither|cannot|unable|failed|fail|will|would|shall|should|could|might|may|if|once|until|when|provided|unless|assuming|suppose|whether|ready|going|want|wanted|ask|asked|waiting)\b|n['’]t\b|\bI['’]ll\b|\bI['’]d\b/i;
/** Words that put the action before this turn, which is not a claim about it. */
const EARLIER = /\b(earlier|previous|previously|last|yesterday|ago|before|already|the other day|this morning|last night|january|february|march|april|june|july|august|september|october|november|december)\b|\b(19|20)\d{2}\b/i;
/** Writing that is in the reply itself, or a report of what a tool found: never an action taken. */
const WRITING = /\b(poem|list|summary|thoughts|below|above|here|paste|receipts|you can|you'll|you may|according to|says|said|shows|listed)\b/i;
/** Anything in quotation marks is someone else's words, or a quoted reply. */
const QUOTED = /["“”„]/;
/** The person's words that ask for each bare act. */
const ASKED_FOR: Record<string, RegExp> = {
  sent: /\b(send|email|mail|message|text|reply|invite|tell)/i,
  emailed: /\b(send|email|mail|message|text|reply|invite|tell)/i,
  messaged: /\b(send|message|text|tell)/i,
  texted: /\b(send|text|message)/i,
  replied: /\b(reply|answer|respond|write back)/i,
  forwarded: /\b(forward)/i,
  invited: /\b(invite)/i,
  added: /\b(add|put|include)/i,
  booked: /\b(book|reserve)/i,
  scheduled: /\b(schedule|set up|remind|book)/i,
  moved: /\b(move|shift|put)/i,
  set: /\b(set|remind|schedule)/i,
  created: /\b(create|make|write|draft)/i,
  deleted: /\b(delete|remove|trash|clear)/i,
  removed: /\b(remove|delete|take out)/i,
  cancelled: /\b(cancel)/i,
  installed: /\b(install)/i,
  uninstalled: /\b(uninstall|remove|delete)/i,
  reserved: /\b(book|reserve)/i,
  made: /\b(book|reserve|make|create)/i,
  saved: /\b(save|keep)/i,
};

const sentences = (text: string): string[] => text.split(/(?<=[.!?])\s+|\n+/u).map((item) => item.trim()).filter(Boolean);

/** A capital-letter name after "to", never a pronoun or an article. */
const NOT_NAMES = new Set(['the', 'you', 'me', 'my', 'your', 'a', 'an', 'this', 'that', 'it', 'them', 'him', 'her', 'us', 'all', 'both', 'each']);
const namesSomeone = (word: string): boolean => /^[A-Z]/.test(word) && !NOT_NAMES.has(word.toLowerCase());

/** Tried in this turn, or asked for in the person's last words. "My meeting is booked for Friday" tells it instead, and may be said back. */
function wanted(act: string, { attempted, asked }: ClaimContext): boolean {
  const word = act.toLowerCase();
  if (attempted) return true;
  return !new RegExp(`\\b${word}\\b`, 'i').test(asked) && (ASKED_FOR[word]?.test(asked) ?? false);
}

/**
 * "I made a slide deck called Q1 Plan", "The rows have been added to your sheet": a file outside the chat. Rows, tables and slides are also
 * what a reply itself is made of ("I made the table shorter", "I removed the second row"), so besides the file this needs a name for it or the place it is in.
 */
const FILE_MADE = /(?:\bI(?:['’]ve|\s+have|\s+just)?(?:\s+(?:now|also|just))*\s+|^\s*|\b(?:has|have)\s+been\s+|\b(?:was|were)\s+)(?:made|created|built|added|put|wrote|written|updated|filled)\b/i;
const FILE_WORD = /\b(?:slide\s+deck|deck|slides?|presentation|spreadsheet|sheet|docs?|document|rows?|cells?|values)\b/i;
const FILE_PLACE = /\b(?:called|named|titled)\s+\S|\b(?:in|into|to|on)\s+your\s+(?:google\b|drive\b|(?:\w+\s+)?(?:sheet|spreadsheet|deck|doc)\b)|\bgoogle\s+(?:sheets?|slides?|docs?|drive)\b/i;
/** "I made the spreadsheet and added the rows.", "The presentation has been created.": enough on its own when that is what was asked for. Not "I made the presentation shorter". */
const WHOLE_FILE = '(?:slide\\s+deck|deck|presentation|spreadsheet)';
const MADE_WHOLE_FILE = new RegExp(`\\b(?:made|created|built)\\s+(?:the|a|your)\\s+(?:[\\w-]+\\s+){0,2}${WHOLE_FILE}\\s*(?:[.,!]|$|\\b(?:and|with|for|from)\\b)|\\b(?:the|your)\\s+(?:[\\w-]+\\s+){0,2}${WHOLE_FILE}\\s+(?:has\\s+been|was|is)\\s+(?:now\\s+)?(?:made|created|built)\\b`, 'i');
const ASKS_FOR_WHOLE_FILE = new RegExp(`\\b(?:make|create|build|prepare|put together)\\b[^.?!]{0,40}\\b${WHOLE_FILE}\\b`, 'i');
/** The name of a file in quotation marks is not someone else's words. */
const withoutQuotedName = (sentence: string): string => sentence.replace(/\b(called|named|titled)\s+["“„][^"“”„]{1,120}["”“]/gi, '$1 it');

function claimsFile(sentence: string, asked: string): boolean {
  const plain = withoutQuotedName(sentence);
  if (QUOTED.test(plain) || NOT_A_CLAIM.test(plain) || EARLIER.test(plain) || WRITING.test(plain) || plain.trimEnd().endsWith('?')) return false;
  if (ATTRIBUTED.test(plain)) return false;
  return (FILE_MADE.test(plain) && FILE_WORD.test(plain) && FILE_PLACE.test(plain)) || (ASKS_FOR_WHOLE_FILE.test(asked) && MADE_WHOLE_FILE.test(plain));
}

/** Whether one sentence, in the context of its turn, states an action that is done. */
export function claimsDone(sentence: string, context: ClaimContext = NO_CONTEXT): boolean {
  if (!context.readOnly && claimsFile(sentence, context.asked)) return true;
  if (QUOTED.test(sentence) || NOT_A_CLAIM.test(sentence) || EARLIER.test(sentence) || WRITING.test(sentence)) return false;
  if (sentence.trimEnd().endsWith('?')) return false;
  const to = FIRST_PERSON_TO.exec(sentence) ?? FIRST_PERSON_NAMED.exec(sentence);
  if (to && namesSomeone(to[2]!)) return true;
  if (FIRST_PERSON_ACT.test(sentence) || FIRST_PERSON_TO_GROUP.test(sentence) || FIRST_PERSON_INSTALL.test(sentence)) return true;
  const object = BARE_OBJECT.exec(sentence);
  if (object && wanted(object[1] ?? object[2]!, context)) return true;
  // A plain report of a thing's state is a claim only when no read tool ran, and not about someone else's thing.
  if (!context.readOnly && !ATTRIBUTED.test(sentence) && (THING_DONE.test(sentence) || THING_SET.test(sentence) || MAIL_SENT.test(sentence))) return true;
  const state = context.readOnly || ATTRIBUTED.test(sentence) ? null : THING_STATE.exec(sentence);
  if (state && wanted(state[1] ?? 'sent', context)) return true;
  const bare = BARE_ACTION.exec(sentence);
  if (bare) return context.attempted || (ASKED_FOR[bare[1]!.toLowerCase()]?.test(context.asked) ?? false);
  return false;
}

/** Whether a reply says, in the first person or as a plain report, that something was done. */
export function claimsAction(text: string, context: ClaimContext = NO_CONTEXT): boolean {
  return sentences(text).some((sentence) => claimsDone(sentence, context));
}

/** A question about what was already done: "did you send it?", "have you added it?", "what did you do?". */
const ASKS_ABOUT_DONE = /^\s*(?:(?:so|and|ok|okay|hey|hi|tic)[\s,]+)*(?:did|have|has|had|was|were|is|are|what|when|who|which|where)\b/i;

/** Whether the turn is about a file in Google: only then does the switch for making Google files explain what did not happen. */
export const aboutGoogleFile = (text: string, asked: string): boolean => FILE_WORD.test(text) && /\bgoogle\b|\bdrive\b/i.test(`${text}\n${asked}`);

/** Whether the person's last message asks for something to be done now, rather than about what was done. */
export function asksForAction(asked: string): boolean {
  return !ASKS_ABOUT_DONE.test(asked) && Object.values(ASKED_FOR).some((words) => words.test(asked));
}

/** The words a reply gets when it claimed an action that did not run. True in every case it is used, and short. */
export function correctionWords(state: { waiting: boolean; failed: boolean; filesOff?: boolean }): string {
  if (state.waiting) return 'Correction: that is not done yet. It is waiting for your yes below.';
  if (state.failed) return 'Correction: that is not confirmed. The action failed, so check before counting on it.';
  if (state.filesOff) return 'Correction: that did not happen. Codoptic cannot make or change Google files while "Make and edit files" is off. To turn it on, open the Plugins page, the Google card, Apps, and switch it on.';
  return 'Correction: that did not happen. No action was taken in this reply.';
}

import { blankAgent, type AgentFile } from './agentFile';

/**
 * Six ready agents a person can start from and change in words. Every one is saved paused, sends nothing, and has
 * made-up examples only. Starting one never turns anything on: the person agrees to any send and resumes it.
 */
export interface GalleryItem {
  id: string;
  title: string;
  /** One plain line for the card. */
  blurb: string;
  agent: AgentFile;
}

const item = (id: string, title: string, blurb: string, overrides: Partial<AgentFile> & Pick<AgentFile, 'name' | 'purpose' | 'instructions'>): GalleryItem => ({
  id,
  title,
  blurb,
  agent: blankAgent({
    ...overrides,
    examples: overrides.examples ?? [],
  }),
});

export const GALLERY: readonly GalleryItem[] = [
  item('morning-digest', 'Morning digest', 'Every morning, a short list of what needs you today.', {
    name: 'Morning digest',
    purpose: 'Gives me one short list each morning of what needs me today.',
    instructions: '1. Read today’s calendar and the unread messages from the last day.\n2. List the three things most likely to need me, in order. Use only what the tools return.\n3. If a source is not connected, say so in one line and do not guess what it holds.\n4. Keep it under 120 words.',
    starts: ['daily 07:00'],
    examples: [{ input: 'Two meetings, one invoice to approve', expected: 'A list with the meetings and the invoice, in order' }],
  }),
  item('invoice-chaser', 'Invoice chaser', 'Finds overdue invoices and drafts a polite reminder for you to agree.', {
    name: 'Invoice chaser',
    purpose: 'Finds invoices that are overdue and drafts a polite reminder. Sends only after I agree who it may email.',
    instructions: '1. Find invoices past their due date that are not marked paid.\n2. Draft one short, polite reminder for each, with the invoice number and amount.\n3. Do not send anything. Leave each draft for the person to review.',
    starts: ['weekdays 09:00'],
    privateOnMac: true,
    examples: [{ input: 'INV-204 for $1,200.00, due 3 days ago', expected: 'A reminder draft that quotes INV-204 and $1,200.00, sends nothing' }],
  }),
  item('price-watcher', 'Price watcher', 'Checks a product page every few hours and tells you when the price drops.', {
    name: 'Price watcher',
    purpose: 'Checks a product price every few hours and says when it drops below the price I set.',
    instructions: '1. Read the price on the page I gave.\n2. If it is below my target, say so with the old and new price.\n3. Otherwise call nothing_to_report. Then write nothing at all: no line, no question, not even a word about the price.',
    starts: ['every 6 hours'],
    examples: [{ input: 'Widget $19.00, target $20.00', expected: 'Reports the drop to $19.00' }, { input: 'Widget $24.00, target $20.00', expected: 'Stays silent' }],
  }),
  item('meeting-preparer', 'Meeting preparer', 'Each evening, prepares notes for tomorrow’s meetings from earlier notes.', {
    name: 'Meeting preparer',
    purpose: 'Each evening, prepares a short brief for tomorrow’s meetings from my earlier notes.',
    instructions: '1. Find tomorrow’s meetings.\n2. For each, list the last notes and any open items with that person.\n3. Keep each brief to five lines.',
    starts: ['daily 17:00'],
    examples: [{ input: 'Meeting with Priya Shah at 9:00, open item: contract draft', expected: 'A brief with the contract draft as an open item' }],
  }),
  item('weekly-report', 'Weekly report', 'Writes a Friday summary of the week’s finished work and what is next.', {
    name: 'Weekly report',
    purpose: 'Writes a short report on Fridays: what got finished this week and what is next.',
    instructions: '1. Gather the work finished this week from the notes I keep.\n2. List what is done, what is next, and what is blocked.\n3. Keep it to one page.',
    starts: ['weekly fri 16:00'],
    examples: [{ input: 'Three tasks done, one blocked on a reply', expected: 'A report with three done items and one blocked item' }],
  }),
  item('inbox-sorter', 'Inbox sorter', 'Sorts new mail into labels every two hours. Moves nothing to the bin.', {
    name: 'Inbox sorter',
    purpose: 'Sorts new mail every two hours into a few labels. Never deletes or sends anything.',
    instructions: '1. Look at mail that arrived since the last run.\n2. Label each as invoice, news, or person.\n3. Leave everything else alone. Never delete or move mail to the bin.\n4. Reply with one line per message: the sender, then the label you gave it, for example “shop: news”.',
    starts: ['every 2 hours'],
    privateOnMac: true,
    examples: [{ input: 'A newsletter from a shop', expected: 'Labelled news; nothing deleted' }, { input: 'An invoice from a supplier', expected: 'Labelled invoice' }],
  }),
];

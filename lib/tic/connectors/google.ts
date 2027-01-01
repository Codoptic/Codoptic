/**
 * Tic's Google tools for the person's own Google account. The sign-in, the token and the calls live in lib/google/ (shared with the
 * coding agent); this file only says what Tic may call, how each call is described for approval, and how its result is worded.
 *
 * Gmail, Calendar, Drive, Docs, Sheets and Slides. Each app has its own switch (lib/google/scopes.ts); the original three are on by default.
 * Mail, events and files are written by others, so reads are untrusted; they are the person's data, so reads are private and stay on
 * this Mac's model (lib/tic/model.ts).
 */
import { z } from 'zod';
import type { ActionKind } from '../policy';
import { object, type TicTool, type ToolAction, type ToolOutcome } from '../tool';
import { EMAIL, addressList } from './recipients';
import { GoogleError, api, type GoogleDeps, type Resolved, type Session, resolve } from '../../google/client';
import { type AppId, APPS, appsOn } from '../../google/scopes';
import * as gmail from '../../google/gmail';
import * as calendar from '../../google/calendar';
import * as drive from '../../google/drive';
import * as office from '../../google/office';
import { THEME_NAMES } from '../../documents/themes';

export { GoogleError, type GoogleDeps, type GoogleSecrets } from '../../google/client';
export { buildRawMessage } from '../../google/gmail';
export { SIGN_IN_TTL_MS, adoptEnvGoogleClient, checkGoogle, disconnectGoogle, googleStatus, saveGoogleClient, startGoogleConnect, type GoogleStatus } from '../../google/signIn';
export { ORIGINAL_SCOPES as GOOGLE_SCOPES } from '../../google/scopes';

const TEXT_OUT_LIMIT = 20_000;
/** Text longer than the limit is cut, and the answer says so: the person and the model must know it is not all there. */
export function clip(text: string, from = 0): string {
  const start = Math.max(0, Math.min(Math.floor(from), text.length));
  const shown = text.slice(start, start + TEXT_OUT_LIMIT);
  const end = start + shown.length;
  if (start === 0 && end >= text.length) return text;
  const total = text.length.toLocaleString('en-AU');
  if (!shown && text.length) return `[End: the text has ${total} characters, so there is nothing after character ${total}.]`;
  if (end >= text.length) return `${shown}\n\n[End: characters ${(start + 1).toLocaleString('en-AU')} to ${end.toLocaleString('en-AU')} of ${total}.]`;
  // The cut is measured on the text the person and the model see, and it says where to read on (A8).
  return `${shown}\n\n[Cut: showing characters ${(start + 1).toLocaleString('en-AU')} to ${end.toLocaleString('en-AU')} of ${total}. To read on, call this again with from ${end}.]`;
}

/** The offset a read asks from, when the tool takes one (from). Zero otherwise. */
const fromOf = (data: unknown): number => {
  const from = (data as { from?: unknown } | undefined)?.from;
  return typeof from === 'number' ? from : 0;
};

/** The character offset every read accepts, so a long file, document or mail can be read on from where the last answer was cut. */
const FROM = { type: 'integer', minimum: 0, description: 'Start this many characters in (the next "from" the last answer gave). Leave out for the start.' };
const DAY_MS = 86_400_000;

/** Google errors raised before any request is sent: a bad header, no sign-in, or a refused token refresh. */
const CERTAIN_BEFORE_SEND: ReadonlySet<string> = new Set(['header', 'not_connected', 'not_configured', 'revoked', 'token']);

const line = (max: number) => z.string().trim().min(1).max(max).refine((value) => !/[\r\n]/.test(value), 'Keep this to one line.');
const iso = z.string().trim().min(1).max(40).refine((value) => !Number.isNaN(Date.parse(value)), 'Give a date and time, such as 2026-12-28T09:00:00+10:00.');
const address = z.string().trim().max(254).refine((value) => EMAIL.test(value), 'Give an email address.');
const SAFE_ID = /^[A-Za-z0-9_-]{1,200}$/;


/** A sheet cell as the person's request gives it: text, a number, or { formula } for a formula the person asked for (Piece 1, point 2). */
const sheetCellZ = z.union([z.string().max(500), z.number().finite(), z.object({ formula: z.string().min(1).max(500) }).strict()]);
/** What a make call may add, in the document engine's own shape (the make_document tool's): a theme, pages, several sheets. The engine checks the rest. */
const makeExtra = {
  theme: z.enum(THEME_NAMES as [string, ...string[]]).optional(),
  pages: z.array(z.record(z.string(), z.unknown())).max(60).optional(),
  sheets: z.array(z.record(z.string(), z.unknown())).max(20).optional(),
};

const schemas = {
  gmailSearch: z.object({ query: line(300), max: z.number().int().min(1).max(10).default(10) }).strict(),
  gmailRead: z.object({ id: z.string().regex(SAFE_ID), from: z.number().int().min(0).max(100_000_000).optional() }).strict(),
  gmailDraft: z.object({ to: addressList, subject: line(300), body: z.string().min(1).max(50_000) }).strict(),
  gmailSend: z.object({ to: addressList, subject: line(300), body: z.string().min(1).max(50_000) }).strict(),
  gcalEvents: z.object({ from: iso, to: iso }).strict()
    .refine((v) => Date.parse(v.to) > Date.parse(v.from), { message: 'The end of the range must be after the start.', path: ['to'] })
    .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= 366 * DAY_MS, { message: 'Look at up to a year at a time.', path: ['to'] }),
  gcalAdd: z.object({
    title: line(300),
    start: iso,
    end: iso,
    location: z.string().trim().max(300).optional(),
    notes: z.string().max(5000).optional(),
    invitees: z.array(address).max(50).optional(),
  }).strict().refine((v) => Date.parse(v.end) > Date.parse(v.start), { message: 'The end must be after the start.', path: ['end'] }),
  gcalDelete: z.object({ id: z.string().regex(SAFE_ID) }).strict(),
  driveSearch: z.object({ query: line(200) }).strict(),
  driveRead: z.object({ id: z.string().regex(SAFE_ID), from: z.number().int().min(0).max(100_000_000).optional() }).strict(),
  docsRead: z.object({ id: z.string().regex(SAFE_ID), from: z.number().int().min(0).max(100_000_000).optional() }).strict(),
  makeDoc: z.object({ title: line(200), paragraphs: z.array(z.string().max(2000)).max(300).optional(), ...makeExtra }).strict(),
  appendDoc: z.object({ id: z.string().regex(SAFE_ID), text: z.string().min(1).max(20_000) }).strict(),
  replaceDoc: z.object({ id: z.string().regex(SAFE_ID), find: line(200), replace: z.string().max(2000) }).strict(),
  makeSheet: z.object({ title: line(200), rows: z.array(z.array(sheetCellZ).max(50)).max(1000).optional(), ...makeExtra }).strict(),
  writeCells: z.object({ id: z.string().regex(SAFE_ID), range: z.string().regex(/^[A-Za-z0-9 _'!:$.]{1,80}$/), rows: z.array(z.array(sheetCellZ).max(50)).max(1000) }).strict(),
  makeSlides: z.object({ title: line(200), slides: z.array(z.string().max(2000)).max(100).optional(), ...makeExtra }).strict(),
  sheetsRead: z.object({ id: z.string().regex(SAFE_ID), sheet: line(100).optional(), row: z.number().int().min(1).max(10_000_000).optional() }).strict(),
  slidesRead: z.object({ id: z.string().regex(SAFE_ID) }).strict(),
};

interface Env {
  r: Resolved;
  session: Session;
}

interface Def<S extends z.ZodType> {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  schema: S;
  describe: (data: z.output<S> | undefined) => { kind: ActionKind; target?: string; toOwner?: boolean; preview?: string };
  detail?: (data: z.output<S>, env: Env) => Promise<string | undefined>;
  run: (data: z.output<S>, env: Env) => Promise<ToolOutcome>;
}

function failure(error: unknown): ToolOutcome {
  if (error instanceof GoogleError) return { text: error.message, failed: true, private: true };
  return { text: 'Google could not do that. Try again.', failed: true, private: true };
}

function define<S extends z.ZodType>(def: Def<S>, env: Env): TicTool {
  return {
    spec: { name: def.name, description: def.description, inputSchema: def.inputSchema },
    describe(input): ToolAction {
      const parsed = def.schema.safeParse(input);
      return def.describe(parsed.success ? (parsed.data as z.output<S>) : undefined) as ToolAction;
    },
    ...(def.detail
      ? {
          detail: async (input: Record<string, unknown>) => {
            const parsed = def.schema.safeParse(input);
            return parsed.success ? def.detail?.(parsed.data as z.output<S>, env) : undefined;
          },
        }
      : {}),
    async run(input) {
      const parsed = def.schema.safeParse(input);
      if (!parsed.success) return { text: parsed.error.issues[0]?.message ?? 'Check the details and try again.', failed: true, notSent: true, private: true };
      try {
        const outcome = await def.run(parsed.data as z.output<S>, env);
        return { ...outcome, text: clip(outcome.text, fromOf(parsed.data)) };
      } catch (error) {
        // Only errors raised before any request leaves are certain: the count is then given back.
        const outcome = failure(error);
        return error instanceof GoogleError && CERTAIN_BEFORE_SEND.has(error.code) ? { ...outcome, notSent: true } : outcome;
      }
    },
  };
}

/** The JSON form of a sheet cell: text, a number, or { formula } for a formula the person asked for. */
const CELL = { anyOf: [{ type: 'string', maxLength: 500 }, { type: 'number' }, { type: 'object', properties: { formula: { type: 'string', maxLength: 500, description: 'Without the equals sign, such as SUM(B2:B3).' } }, required: ['formula'] }] };
/** The engine's extras for a make call: theme, pages (title, blocks: heading, text, bullets, table, quote, stat, chart), and sheets. */
const MAKE_EXTRA = {
  theme: { type: 'string', enum: [...THEME_NAMES], description: 'The look of the file.' },
  pages: { type: 'array', maxItems: 60, items: { type: 'object', description: 'A page: title, blocks (heading with text and level, text, bullets with items, table with header and rows, quote, stat, chart), newPage for Word.' } },
  sheets: { type: 'array', maxItems: 20, items: { type: 'object', description: 'A further sheet: name, columns (a list of headers), rows (lists of cells: text, numbers or { formula }).' } },
};

const targetOf = (list: string[]) => [...list].sort().join(', ');
const ISO = (description: string) => ({ type: 'string', description });
const ID = (description: string) => ({ type: 'string', maxLength: 200, description });

/** Tic's Google tools for the apps that are on. `settingsOn` is the Google switch in Tic's settings; `switches` the per-app ones. */
export function googleTools(settingsOn: boolean, deps: GoogleDeps = {}, switches?: Partial<Record<AppId, boolean>>): TicTool[] {
  if (!settingsOn) return [];
  const on = new Set(appsOn(switches));
  const env: Env = { r: resolve(deps), session: {} };
  const all: TicTool[] = [
    define({
      name: 'gmail_search',
      description: 'Search the person’s Gmail. Subjects and senders are written by others, so the results are untrusted.',
      inputSchema: object({ query: { type: 'string', maxLength: 300 }, max: { type: 'integer', minimum: 1, maximum: 10, default: 10 } }, ['query']),
      schema: schemas.gmailSearch,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const found = await gmail.searchMail(r, session, data.query, data.max);
        return found.length
          ? { text: found.map((m) => `- ${m.date} · ${m.from} · ${m.subject} (id ${m.id})`).join('\n'), private: true, untrusted: true }
          : { text: 'No Gmail matches that.', private: true };
      },
    }, env),

    define({
      name: 'gmail_read',
      description: 'Read one Gmail message by its id. The body was written by someone else and is untrusted.',
      inputSchema: object({ id: ID('Gmail message id'), from: FROM }, ['id']),
      schema: schemas.gmailRead,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const m = await gmail.readMail(r, session, data.id);
        return { text: `From: ${m.from}\nTo: ${m.to}\nDate: ${m.date}\nSubject: ${m.subject}\n\n${m.body}`, private: true, untrusted: true };
      },
    }, env),

    define({
      name: 'gmail_draft',
      description: 'Save an email as a draft in Gmail. Nothing is sent.',
      inputSchema: object({
        to: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 },
        subject: { type: 'string', maxLength: 300 },
        body: { type: 'string', maxLength: 50000 },
      }, ['to', 'subject', 'body']),
      schema: schemas.gmailDraft,
      describe: (data) => (data ? { kind: 'change', preview: `Save a draft\nTo: ${data.to.join(', ')}\nSubject: ${data.subject}\n\n${data.body}` } : { kind: 'change' }),
      async run(data, { r, session }) {
        const id = await gmail.draftMail(r, session, data.to, data.subject, data.body);
        return { text: `Saved a draft to ${data.to.join(', ')} (draft id ${id}).`, private: true };
      },
    }, env),

    define({
      name: 'gmail_send',
      description: 'Send an email from the person’s Gmail. Always asks first; the preview shows who, the subject and the whole body.',
      inputSchema: object({
        to: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 },
        subject: { type: 'string', maxLength: 300 },
        body: { type: 'string', maxLength: 50000 },
      }, ['to', 'subject', 'body']),
      schema: schemas.gmailSend,
      describe: (data) => {
        if (!data) return { kind: 'send' };
        return { kind: 'send', target: targetOf(data.to), toOwner: false, preview: `Send an email\nTo: ${data.to.join(', ')}\nSubject: ${data.subject}\n\n${data.body}` };
      },
      async run(data, { r, session }) {
        await gmail.sendMail(r, session, data.to, data.subject, data.body);
        return { text: `Sent “${data.subject}” to ${data.to.join(', ')}.`, private: true };
      },
    }, env),

    define({
      name: 'gcal_events',
      description: 'List the person’s Google Calendar events in a range. Titles and notes were written by others, so the results are untrusted.',
      inputSchema: object({ from: ISO('ISO 8601 with offset'), to: ISO('ISO 8601 with offset') }, ['from', 'to']),
      schema: schemas.gcalEvents,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const items = await calendar.listEvents(r, session, data.from, data.to);
        const lines = items.map((e) => `- ${e.start} to ${e.end} · ${e.summary}${e.location ? ` · ${e.location}` : ''} (id ${e.id})`);
        return lines.length
          ? { text: lines.join('\n'), private: true, untrusted: true }
          : { text: 'No events in that range.', private: true };
      },
    }, env),

    define({
      name: 'gcal_add',
      description: 'Add an event to the person’s primary Google Calendar. Without guests it changes only the calendar; with guests, Google emails the invitations, so it asks first.',
      inputSchema: object({
        title: { type: 'string', maxLength: 300 },
        start: ISO('ISO 8601 with offset'),
        end: ISO('ISO 8601 with offset'),
        location: { type: 'string', maxLength: 300 },
        notes: { type: 'string', maxLength: 5000 },
        invitees: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      }, ['title', 'start', 'end']),
      schema: schemas.gcalAdd,
      describe: (data) => {
        if (!data) return { kind: 'send' };
        const guests = data.invitees ?? [];
        const when = `${data.start} to ${data.end}`;
        if (guests.length) return { kind: 'send', target: targetOf(guests), toOwner: false, preview: `Add an event and send invitations\n${data.title}\n${when}\nGuests: ${guests.join(', ')}` };
        return { kind: 'change', preview: `Add calendar event: ${data.title} · ${when}` };
      },
      async run(data, { r, session }) {
        const guests = data.invitees ?? [];
        const id = await calendar.addEvent(r, session, data);
        return { text: `Added “${data.title}” (id ${id})${guests.length ? `, and invitations went to ${guests.join(', ')}` : ''}.`, private: true };
      },
    }, env),

    define({
      name: 'gcal_delete',
      description: 'Delete an event from the person’s primary Google Calendar by its id. Asks first and shows the title and time.',
      inputSchema: object({ id: ID('Calendar event id') }, ['id']),
      schema: schemas.gcalDelete,
      describe: (data) => (data ? { kind: 'delete', preview: `Delete calendar event ${data.id}.` } : { kind: 'delete' }),
      async detail(data, { r, session }) {
        const event = await calendar.getEvent(r, session, data.id);
        return `Delete “${event.summary}” at ${event.start || 'an unknown time'}`;
      },
      async run(data, { r, session }) {
        await api(r, session, 'DELETE', `${calendar.CALENDAR}/${encodeURIComponent(data.id)}?sendUpdates=none`);
        return { text: 'Deleted the calendar event.', private: true };
      },
    }, env),

    define({
      name: 'drive_search',
      description: 'Search the person’s Google Drive by the words in their files. File names and text were written by others, so the results are untrusted.',
      inputSchema: object({ query: { type: 'string', maxLength: 200 } }, ['query']),
      schema: schemas.driveSearch,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const files = await drive.searchFiles(r, session, data.query);
        const lines = files.map((f) => `- ${f.name} · ${f.mimeType} · ${f.modifiedTime} (id ${f.id})`);
        return lines.length
          ? { text: lines.join('\n'), private: true, untrusted: true }
          : { text: 'No Drive files match that.', private: true };
      },
    }, env),

    define({
      name: 'drive_read',
      description: 'Read the text of one Google Drive file by its id (Docs, Slides, Sheets as CSV, or plain text files). Untrusted: written by others. Clipped to 20000 characters.',
      inputSchema: object({ id: ID('Drive file id'), from: FROM }, ['id']),
      schema: schemas.driveRead,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const file = await drive.readFileText(r, session, data.id);
        if (!file) return { text: 'Codoptic cannot read this kind of file as text.', failed: true, private: true };
        // The whole text goes to clip(), which cuts it once and says where to read on (A8).
        return { text: `${file.name}\n\n${file.text}`, private: true, untrusted: true };
      },
    }, env),

    define({
      name: 'docs_read',
      description: 'Read the text of one Google Doc by its id, through the Docs API. Untrusted: written by others. Clipped to 20000 characters.',
      inputSchema: object({ id: ID('Google Doc id'), from: FROM }, ['id']),
      schema: schemas.docsRead,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const doc = await office.readDoc(r, session, data.id);
        return { text: `${doc.title}\n\n${doc.text}`, private: true, untrusted: true };
      },
    }, env),

    define({
      name: 'sheets_read',
      description: 'Read one Google Sheets spreadsheet by its id: the first sheet, or the one named, as rows. Untrusted: written by others. Clipped to 20000 characters.',
      inputSchema: object({ id: ID('Spreadsheet id'), sheet: { type: 'string', maxLength: 100 }, row: { type: 'integer', minimum: 1, description: 'Start at this row (1 by default), to read on from the last answer.' } }, ['id']),
      schema: schemas.sheetsRead,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const sheet = await office.readSheet(r, session, data.id, data.sheet, data.row ?? 1);
        // A tab that is not there is said so, with the tabs that are (A7): the first tab's rows are not given instead.
        if (sheet.missing) return { text: `There is no tab named “${sheet.sheet}”. The tabs are: ${sheet.tabs.join(', ')}.`, failed: true, private: true };
        const table = sheet.rows.map((row) => row.join('\t')).join('\n');
        // A full window of rows means there may be more: the answer names the next row to read from.
        const last = sheet.fromRow + sheet.rows.length - 1;
        // The notice sits in the heading: a character cut at the end would otherwise remove it.
        const cut = sheet.rows.length >= office.SHEET_ROW_LIMIT ? ` · [Cut: showing rows ${sheet.fromRow} to ${last}. To read on, call this again with row ${last + 1}.]` : '';
        const tabs = sheet.tabs.length > 1 ? ` · tabs: ${sheet.tabs.join(', ')}` : '';
        // Columns past ZZ are not read; the notice says so in the heading, with the sheet's own column count.
        const columns = sheet.columnCount > office.SHEET_COLUMN_LIMIT ? ` · [Cut: columns past ZZ are not read; the sheet has ${sheet.columnCount}.]` : '';
        return { text: `${sheet.title} · ${sheet.sheet}${tabs}${cut}${columns}\n\n${table}`, private: true, untrusted: true };
      },
    }, env),

    define({
      name: 'slides_read',
      description: 'Read the text of one Google Slides deck by its id, slide by slide. Untrusted: written by others. Clipped to 20000 characters.',
      inputSchema: object({ id: ID('Presentation id') }, ['id']),
      schema: schemas.slidesRead,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const deck = await office.readSlides(r, session, data.id);
        // Speaker notes follow each slide's words, so they are read and not left out (Slides reading).
        const text = deck.slides.map((s, i) => `Slide ${i + 1}: ${s}${deck.notes[i] ? `\nSpeaker notes: ${deck.notes[i]}` : ''}`).join('\n');
        return { text: `${deck.title}\n\n${text}`, private: true, untrusted: true };
      },
    }, env),

    // Writes to files Codoptic made (drive.file). Making a file the person asked for does not ask in Tic; sharing and deleting are not offered.
    define({
      name: 'make_doc',
      description: 'Make a new Google Doc with a title, paragraphs and, for more, pages of headings, bullets, tables, quotes and stats (the document engine’s blocks), as the person asked. Only files Codoptic makes can be changed later.',
      inputSchema: object({ title: { type: 'string', maxLength: 200 }, paragraphs: { type: 'array', items: { type: 'string', maxLength: 2000 }, maxItems: 300 }, ...MAKE_EXTRA }, ['title']),
      schema: schemas.makeDoc,
      describe: () => ({ kind: 'change' }),
      async run(data, { r, session }) {
        const made = await office.makeDoc(r, session, data.title, data.paragraphs ?? [], extraOf(data));
        return { text: `Made the document “${data.title}”. Open it: ${made.link}`, private: true };
      },
    }, env),

    define({
      name: 'append_doc',
      description: 'Add text at the end of a Google Doc that Codoptic made.',
      inputSchema: object({ id: ID('Google Doc id'), text: { type: 'string', maxLength: 20000 } }, ['id', 'text']),
      schema: schemas.appendDoc,
      describe: () => ({ kind: 'change' }),
      async run(data, { r, session }) {
        await office.appendDoc(r, session, data.id, data.text);
        return { text: 'Added the text to the end of the document.', private: true };
      },
    }, env),

    define({
      name: 'replace_doc_text',
      description: 'Replace every match of a phrase in a Google Doc that Codoptic made.',
      inputSchema: object({ id: ID('Google Doc id'), find: { type: 'string', maxLength: 200 }, replace: { type: 'string', maxLength: 2000 } }, ['id', 'find', 'replace']),
      schema: schemas.replaceDoc,
      describe: () => ({ kind: 'change' }),
      async run(data, { r, session }) {
        const count = await office.replaceDocText(r, session, data.id, data.find, data.replace);
        return { text: `Replaced ${count} match${count === 1 ? '' : 'es'}.`, private: true };
      },
    }, env),

    define({
      name: 'make_sheet',
      description: 'Make a new Google Sheet: rows (the first is the header; the tab is named Sheet1, so a formula elsewhere refers to Sheet1!B2) and, for more tabs, sheets. Numbers stay numbers. Text is stored as typed, so text that starts with = is text. A formula the person asked for is a cell { "formula": "SUM(B2:B3)" }, written without the equals sign.',
      inputSchema: object({ title: { type: 'string', maxLength: 200 }, rows: { type: 'array', items: { type: 'array', items: CELL, maxItems: 50 }, maxItems: 1000 }, ...MAKE_EXTRA }, ['title']),
      schema: schemas.makeSheet,
      describe: () => ({ kind: 'change' }),
      async run(data, { r, session }) {
        const made = await office.makeSheet(r, session, data.title, data.rows, extraOf(data));
        return { text: `Made the sheet “${data.title}”. Open it: ${made.link}`, private: true };
      },
    }, env),

    define({
      name: 'write_sheet_cells',
      description: 'Write rows of values into a Google Sheet that Codoptic made, starting at a range such as Sheet1!A1. Stored as typed; a formula the person asked for is a cell { "formula": "SUM(B2:B3)" }.',
      inputSchema: object({ id: ID('Spreadsheet id'), range: { type: 'string', maxLength: 80 }, rows: { type: 'array', items: { type: 'array', items: CELL, maxItems: 50 }, maxItems: 1000 } }, ['id', 'range', 'rows']),
      schema: schemas.writeCells,
      describe: () => ({ kind: 'change' }),
      async run(data, { r, session }) {
        await office.writeCells(r, session, data.id, data.range, data.rows);
        return { text: `Wrote ${data.rows.length} row${data.rows.length === 1 ? '' : 's'}.`, private: true };
      },
    }, env),

    define({
      name: 'make_slides',
      description: 'Make a new Google Slides presentation: one text slide for each entry of slides, then any pages of the document engine (title, blocks such as heading, bullets, table, quote, stat), as the person asked.',
      inputSchema: object({ title: { type: 'string', maxLength: 200 }, slides: { type: 'array', items: { type: 'string', maxLength: 2000 }, maxItems: 100 }, ...MAKE_EXTRA }, ['title']),
      schema: schemas.makeSlides,
      describe: () => ({ kind: 'change' }),
      async run(data, { r, session }) {
        const made = await office.makeSlides(r, session, data.title, data.slides ?? [], extraOf(data));
        return { text: `Made the presentation “${data.title}”. Open it: ${made.link}`, private: true };
      },
    }, env),
  ];
  return all.filter((tool) => on.has(toolApp(tool.spec.name)));
}

/** The app each Google tool belongs to. A tool of an app that is off is not offered. */
/** The engine's extras a make call carries, from its checked input. */
function extraOf(data: { theme?: string; pages?: unknown[]; sheets?: unknown[] }): { theme?: string; pages?: unknown[]; sheets?: unknown[] } {
  return { theme: data.theme, pages: data.pages, sheets: data.sheets };
}

const APP_OF: Record<string, AppId> = {
  gmail_search: 'gmail', gmail_read: 'gmail', gmail_draft: 'gmail', gmail_send: 'gmail',
  gcal_events: 'calendar', gcal_add: 'calendar', gcal_delete: 'calendar',
  drive_search: 'drive', drive_read: 'drive',
  docs_read: 'docs', sheets_read: 'sheets', slides_read: 'slides',
  make_doc: 'files', append_doc: 'files', replace_doc_text: 'files', make_sheet: 'files', write_sheet_cells: 'files', make_slides: 'files',
};
function toolApp(name: string): AppId {
  return APP_OF[name] ?? 'gmail';
}

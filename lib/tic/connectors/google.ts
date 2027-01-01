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

export { GoogleError, type GoogleDeps, type GoogleSecrets } from '../../google/client';
export { buildRawMessage } from '../../google/gmail';
export { SIGN_IN_TTL_MS, adoptEnvGoogleClient, disconnectGoogle, googleStatus, saveGoogleClient, startGoogleConnect, type GoogleStatus } from '../../google/signIn';
export { ORIGINAL_SCOPES as GOOGLE_SCOPES } from '../../google/scopes';

const TEXT_OUT_LIMIT = 20_000;
const DAY_MS = 86_400_000;

/** Google errors raised before any request is sent: a bad header, no sign-in, or a refused token refresh. */
const CERTAIN_BEFORE_SEND: ReadonlySet<string> = new Set(['header', 'not_connected', 'not_configured', 'revoked', 'token']);

const line = (max: number) => z.string().trim().min(1).max(max).refine((value) => !/[\r\n]/.test(value), 'Keep this to one line.');
const iso = z.string().trim().min(1).max(40).refine((value) => !Number.isNaN(Date.parse(value)), 'Give a date and time, such as 2026-12-28T09:00:00+10:00.');
const address = z.string().trim().max(254).refine((value) => EMAIL.test(value), 'Give an email address.');
const SAFE_ID = /^[A-Za-z0-9_-]{1,200}$/;

const schemas = {
  gmailSearch: z.object({ query: line(300), max: z.number().int().min(1).max(10).default(10) }).strict(),
  gmailRead: z.object({ id: z.string().regex(SAFE_ID) }).strict(),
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
  driveRead: z.object({ id: z.string().regex(SAFE_ID) }).strict(),
  docsRead: z.object({ id: z.string().regex(SAFE_ID) }).strict(),
  sheetsRead: z.object({ id: z.string().regex(SAFE_ID), sheet: line(100).optional() }).strict(),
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
        return { ...outcome, text: outcome.text.slice(0, TEXT_OUT_LIMIT) };
      } catch (error) {
        // Only errors raised before any request leaves are certain: the count is then given back.
        const outcome = failure(error);
        return error instanceof GoogleError && CERTAIN_BEFORE_SEND.has(error.code) ? { ...outcome, notSent: true } : outcome;
      }
    },
  };
}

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
      inputSchema: object({ id: ID('Gmail message id') }, ['id']),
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
      inputSchema: object({ id: ID('Drive file id') }, ['id']),
      schema: schemas.driveRead,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const file = await drive.readFileText(r, session, data.id);
        if (!file) return { text: 'Codoptic cannot read this kind of file as text.', failed: true, private: true };
        return { text: `${file.name}\n\n${file.text.slice(0, TEXT_OUT_LIMIT)}`, private: true, untrusted: true };
      },
    }, env),

    define({
      name: 'docs_read',
      description: 'Read the text of one Google Doc by its id, through the Docs API. Untrusted: written by others. Clipped to 20000 characters.',
      inputSchema: object({ id: ID('Google Doc id') }, ['id']),
      schema: schemas.docsRead,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const doc = await office.readDoc(r, session, data.id);
        return { text: `${doc.title}\n\n${doc.text.slice(0, TEXT_OUT_LIMIT)}`, private: true, untrusted: true };
      },
    }, env),

    define({
      name: 'sheets_read',
      description: 'Read one Google Sheets spreadsheet by its id: the first sheet, or the one named, as rows. Untrusted: written by others. Clipped to 20000 characters.',
      inputSchema: object({ id: ID('Spreadsheet id'), sheet: { type: 'string', maxLength: 100 } }, ['id']),
      schema: schemas.sheetsRead,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const sheet = await office.readSheet(r, session, data.id, data.sheet);
        const table = sheet.rows.map((row) => row.join('\t')).join('\n');
        return { text: `${sheet.title} · ${sheet.sheet}\n\n${table}`.slice(0, TEXT_OUT_LIMIT), private: true, untrusted: true };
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
        const text = deck.slides.map((s, i) => `Slide ${i + 1}: ${s}`).join('\n');
        return { text: `${deck.title}\n\n${text}`.slice(0, TEXT_OUT_LIMIT), private: true, untrusted: true };
      },
    }, env),
  ];
  return all.filter((tool) => on.has(toolApp(tool.spec.name)));
}

/** The app a Google tool belongs to, by its name prefix. */
const APP_PREFIX: Record<AppId, string> = { gmail: 'gmail_', calendar: 'gcal_', drive: 'drive_', docs: 'docs_', sheets: 'sheets_', slides: 'slides_' };
function toolApp(name: string): AppId {
  return APPS.find((app) => name.startsWith(APP_PREFIX[app])) ?? 'gmail';
}

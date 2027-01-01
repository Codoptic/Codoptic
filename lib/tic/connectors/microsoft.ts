/**
 * Tic's Microsoft 365 tools for the person's own account. The sign-in, the token and the calls live in lib/microsoft/ (shared with the
 * coding agent); this file says what Tic may call, how each call is described for approval, and how its result is worded.
 *
 * Each app has its own switch (lib/microsoft/scopes.ts) and is off by default. Mail and events written by others are untrusted. Results
 * are private, so they stay on this Mac's model (lib/tic/model.ts). A send always asks; an invitation asks; a draft does not send.
 */
import { z } from 'zod';
import type { ActionKind } from '../policy';
import { object, type TicTool, type ToolAction, type ToolOutcome } from '../tool';
import { EMAIL, addressList } from './recipients';
import { MicrosoftError, resolve, type MicrosoftDeps, type Resolved, type Session } from '../../microsoft/client';
import { appsOn, type MicrosoftAppId } from '../../microsoft/scopes';
import * as mail from '../../microsoft/mail';
import * as calendar from '../../microsoft/calendar';
import * as teams from '../../microsoft/teams';
import * as files from '../../microsoft/files';
import { macZone } from '../../microsoft/time';
import { MicrosoftNames } from '../../microsoft/names';
import { clip } from './google';

/** How many mail or events one answer may list. The cut is said, with the way on, by clip(). */
const LIST_MAX = 10;

/** Errors raised before any request is sent: the count is given back, as Google's are (google.ts CERTAIN_BEFORE_SEND). */
const CERTAIN_BEFORE_SEND: ReadonlySet<string> = new Set(['header', 'input', 'not_connected', 'not_configured', 'revoked', 'token', 'redirect', 'tenant', 'clock', 'admin']);

const line = (max: number) => z.string().trim().min(1).max(max).refine((value) => !/[\r\n]/.test(value), 'Keep this to one line.');
const iso = z.string().trim().min(1).max(40).refine((value) => !Number.isNaN(Date.parse(value)), 'Give a date and time, such as 2027-01-02T09:00:00+11:00.');
const address = z.string().trim().max(254).refine((value) => EMAIL.test(value), 'Give an email address.');
const MSG_ID = z.string().min(1).max(500).regex(/^[A-Za-z0-9_=+/\-.!%]+$/, 'That is not a message id.');
/** Graph ids used in addresses: teams, chats, channels, sites and files (the same set safeId allows in client.ts). */
const GRAPH_ID = z.string().min(1).max(300).regex(/^[A-Za-z0-9:@._=+\-!,]+$/, 'That is not an id from Microsoft.');

const schemas = {
  // A larger number is cut to the list limit, not refused: the answer says what it gave.
  search: z.object({ query: line(300), max: z.number().int().min(1).max(100).default(LIST_MAX).transform((v) => Math.min(v, LIST_MAX)) }).strict(),
  read: z.object({ id: MSG_ID }).strict(),
  draft: z.object({ to: addressList, subject: line(300), body: z.string().min(1).max(50_000) }).strict(),
  reply: z.object({ id: MSG_ID, body: z.string().min(1).max(50_000) }).strict(),
  send: z.object({ to: addressList, subject: line(300), body: z.string().min(1).max(50_000) }).strict(),
  chatMessages: z.object({ chat_id: GRAPH_ID, max: z.number().int().min(1).max(20).default(10) }).strict(),
  chatSend: z.object({ chat_id: GRAPH_ID, text: z.string().min(1).max(4000) }).strict(),
  teamChannels: z.object({ team_id: GRAPH_ID }).strict(),
  channelMessages: z.object({ team_id: GRAPH_ID, channel_id: GRAPH_ID, max: z.number().int().min(1).max(20).default(10) }).strict(),
  filesSearch: z.object({ query: line(200), site: GRAPH_ID.optional() }).strict(),
  sitesSearch: z.object({ query: line(200) }).strict(),
  filesRead: z.object({ id: GRAPH_ID, site: GRAPH_ID.optional() }).strict(),
  filesWriteNew: z.object({ name: line(200), text: z.string().max(files.WRITE_LIMIT), site: GRAPH_ID.optional() }).strict(),
  filesOverwrite: z.object({ id: GRAPH_ID, etag: z.string().min(1).max(500), text: z.string().max(files.WRITE_LIMIT), site: GRAPH_ID.optional() }).strict(),
  events: z.object({ from: iso, to: iso }).strict()
    .refine((v) => Date.parse(v.to) > Date.parse(v.from), { message: 'The end of the range must be after the start.', path: ['to'] })
    .refine((v) => Date.parse(v.to) - Date.parse(v.from) <= 366 * 86_400_000, { message: 'Look at up to a year at a time.', path: ['to'] }),
  addEvent: z.object({
    title: line(300),
    start: iso,
    end: iso,
    location: z.string().trim().max(300).optional(),
    notes: z.string().max(5000).optional(),
    invitees: z.array(address).max(50).optional(),
  }).strict().refine((v) => Date.parse(v.end) > Date.parse(v.start), { message: 'The end must be after the start.', path: ['end'] }),
};

interface Env { r: Resolved; session: Session; zone: string; names: MicrosoftNames }
interface Def<S extends z.ZodType> {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  schema: S;
  describe: (data: z.output<S> | undefined) => { kind: ActionKind; target?: string; toOwner?: boolean; preview?: string };
  /** The preview with the name behind an id, looked up at Microsoft when the person has to be asked. */
  detail?: (data: z.output<S>, env: Env) => Promise<string | undefined>;
  run: (data: z.output<S>, env: Env) => Promise<ToolOutcome>;
}

function failure(error: unknown): ToolOutcome {
  if (error instanceof MicrosoftError) return { text: error.message, failed: true, private: true, ...(CERTAIN_BEFORE_SEND.has(error.code) ? { notSent: true } : {}) };
  return { text: 'Microsoft could not do that. Try again.', failed: true, private: true };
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
        return { ...outcome, text: clip(outcome.text) };
      } catch (error) {
        return failure(error);
      }
    },
  };
}

const chatPreview = (name: string | undefined, words: string) => `Send a Teams message to ${name ?? 'a chat whose name Codoptic could not look up'}\n\n${words}`;
const filePreview = (file: { name: string; folder: string } | undefined, words: string) =>
  `Overwrite ${file ? `${file.name} in ${file.folder}` : 'a file whose name Codoptic could not look up'} with this text:\n\n${words}`;
const targetOf = (list: string[]) => [...list].sort().join(', ');
const ID = (description: string) => ({ type: 'string', maxLength: 500, description });

/**
 * Tic's Microsoft 365 tools for the apps that are on. `settingsOn` is the Microsoft switch in Tic's settings; `switches` the per-app ones.
 * `names` holds the chat and file names Microsoft gave (lib/microsoft/names.ts): a send or an overwrite is named from it, never from
 * what the model wrote. A send is a send whether or not its name is known: Tic looks the name up when it asks (detail), and the coding
 * agent's gate refuses an unnamed one (server.ts). `run` never judges by name: a yes often comes in a later turn, with new tools.
 */
export function microsoftTools(settingsOn: boolean, deps: MicrosoftDeps = {}, switches?: Partial<Record<MicrosoftAppId, boolean>>, names = new MicrosoftNames()): TicTool[] {
  if (!settingsOn) return [];
  const on = new Set(appsOn(switches));
  const env: Env = { r: resolve(deps), session: {}, zone: macZone(), names };
  const all: Array<TicTool & { app: MicrosoftAppId }> = [
    Object.assign(define({
      name: 'outlook_search',
      description: 'Search the person’s Outlook mail. Subjects and senders are written by others, so the results are untrusted.',
      inputSchema: object({ query: { type: 'string', maxLength: 300 }, max: { type: 'integer', minimum: 1, maximum: LIST_MAX, default: LIST_MAX } }, ['query']),
      schema: schemas.search,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const found = await mail.searchMail(r, session, data.query, data.max);
        return found.length
          ? { text: found.map((m) => `- ${m.date} · ${m.from} · ${m.subject} (id ${m.id})`).join('\n'), private: true, untrusted: true }
          : { text: 'No Outlook mail matches that.', private: true };
      },
    }, env), { app: 'mail' as const }),

    Object.assign(define({
      name: 'outlook_read',
      description: 'Read one Outlook message by its id. The body was written by someone else and is untrusted. Text a person could not see is left out.',
      inputSchema: object({ id: ID('Message id') }, ['id']),
      schema: schemas.read,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const m = await mail.readMail(r, session, data.id);
        const hidden = m.hiddenLeftOut > 0 ? '\n\n[Some hidden text was left out; it was not shown in the message.]' : '';
        return { text: `From: ${m.from}\nTo: ${m.to}\nDate: ${m.date}\nSubject: ${m.subject}\n\n${m.body}${hidden}`, private: true, untrusted: true };
      },
    }, env), { app: 'mail' as const }),

    Object.assign(define({
      name: 'outlook_draft',
      description: 'Save an email as a draft in Outlook. Nothing is sent.',
      inputSchema: object({ to: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 }, subject: { type: 'string', maxLength: 300 }, body: { type: 'string', maxLength: 50000 } }, ['to', 'subject', 'body']),
      schema: schemas.draft,
      describe: (data) => (data ? { kind: 'change', preview: `Save a draft\nTo: ${data.to.join(', ')}\nSubject: ${data.subject}\n\n${data.body}` } : { kind: 'change' }),
      async run(data, { r, session }) {
        const id = await mail.draftMail(r, session, data.to, data.subject, data.body);
        return { text: `Saved a draft to ${data.to.join(', ')} (draft id ${id}).`, private: true };
      },
    }, env), { app: 'mail' as const }),

    Object.assign(define({
      name: 'outlook_reply_draft',
      description: 'Save a reply to an Outlook message as a draft, with the person’s words above the quoted mail. Nothing is sent.',
      inputSchema: object({ id: ID('Message id'), body: { type: 'string', maxLength: 50000 } }, ['id', 'body']),
      schema: schemas.reply,
      describe: (data) => (data ? { kind: 'change', preview: `Save a reply draft\n\n${data.body}` } : { kind: 'change' }),
      async run(data, { r, session }) {
        const id = await mail.replyDraft(r, session, data.id, data.body);
        return { text: `Saved a reply draft (draft id ${id}).`, private: true };
      },
    }, env), { app: 'mail' as const }),

    Object.assign(define({
      name: 'outlook_send',
      description: 'Send an email from the person’s Outlook. Always asks first; the preview shows who, the subject and the whole body.',
      inputSchema: object({ to: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 20 }, subject: { type: 'string', maxLength: 300 }, body: { type: 'string', maxLength: 50000 } }, ['to', 'subject', 'body']),
      schema: schemas.send,
      describe: (data) => {
        if (!data) return { kind: 'send' };
        return { kind: 'send', target: targetOf(data.to), toOwner: false, preview: `Send an email\nTo: ${data.to.join(', ')}\nSubject: ${data.subject}\n\n${data.body}` };
      },
      async run(data, { r, session }) {
        await mail.sendMail(r, session, data.to, data.subject, data.body);
        return { text: `Sent “${data.subject}” to ${data.to.join(', ')}.`, private: true };
      },
    }, env), { app: 'mail' as const }),

    Object.assign(define({
      name: 'outlook_events',
      description: 'List the person’s Outlook calendar events in a range, including each occurrence of a repeating event. Shown in the Mac’s time zone. Titles were written by others: untrusted.',
      inputSchema: object({ from: { type: 'string', description: 'ISO 8601 with offset' }, to: { type: 'string', description: 'ISO 8601 with offset' } }, ['from', 'to']),
      schema: schemas.events,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session, zone }) {
        const { events, more } = await calendar.listEvents(r, session, data.from, data.to, zone);
        const lines = events.map((e) => `- ${e.start}${e.allDay ? ' (all day)' : ''} to ${e.end} · ${e.summary}${e.location ? ` · ${e.location}` : ''} (id ${e.id})`);
        if (!lines.length) return { text: 'No events in that range.', private: true };
        return { text: `${lines.join('\n')}${more ? '\n[More events: ask for a shorter range.]' : ''}`, private: true, untrusted: true };
      },
    }, env), { app: 'calendar' as const }),

    Object.assign(define({
      name: 'outlook_add_event',
      description: 'Add an event to the person’s Outlook calendar. Without guests it changes only the calendar; with guests, Outlook invites them, so it asks first.',
      inputSchema: object({
        title: { type: 'string', maxLength: 300 },
        start: { type: 'string', description: 'ISO 8601 with offset' },
        end: { type: 'string', description: 'ISO 8601 with offset' },
        location: { type: 'string', maxLength: 300 },
        notes: { type: 'string', maxLength: 5000 },
        invitees: { type: 'array', items: { type: 'string' }, maxItems: 50 },
      }, ['title', 'start', 'end']),
      schema: schemas.addEvent,
      describe: (data) => {
        if (!data) return { kind: 'send' };
        const guests = data.invitees ?? [];
        const when = `${data.start} to ${data.end}`;
        if (guests.length) return { kind: 'send', target: targetOf(guests), toOwner: false, preview: `Add an event and invite guests\n${data.title}\n${when}\nGuests: ${guests.join(', ')}` };
        return { kind: 'change', preview: `Add calendar event: ${data.title} · ${when}` };
      },
      async run(data, { r, session }) {
        const guests = data.invitees ?? [];
        const id = await calendar.addEvent(r, session, data);
        return { text: `Added “${data.title}” (id ${id})${guests.length ? `, and invitations went to ${guests.join(', ')}` : ''}.`, private: true };
      },
    }, env), { app: 'calendar' as const }),

    Object.assign(define({
      name: 'teams_chats',
      description: 'List the person’s recent Teams chats: their id, topic and kind. Topics were written by others: untrusted.',
      inputSchema: object({}),
      schema: z.object({}).strict(),
      describe: () => ({ kind: 'read' }),
      async run(_data, { r, session, names: known }) {
        const chats = await teams.listChats(r, session);
        if (!chats.length) return { text: 'No Teams chats found.', private: true };
        for (const c of chats) known.rememberChat(c.id, c.topic, c.members);
        return { text: chats.map((c) => `- ${c.topic || `(no topic) with ${c.members.join(', ') || 'no names given'}`} · ${c.type} (chat id ${c.id})`).join('\n'), private: true, untrusted: true };
      },
    }, env), { app: 'teams' as const }),

    Object.assign(define({
      name: 'teams_chat_messages',
      description: 'Read the latest messages of one Teams chat, as text. Messages were written by others: untrusted. Text a person could not see is left out.',
      inputSchema: object({ chat_id: ID('Chat id'), max: { type: 'integer', minimum: 1, maximum: 20, default: 10 } }, ['chat_id']),
      schema: schemas.chatMessages,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const msgs = await teams.chatMessages(r, session, data.chat_id, data.max);
        if (!msgs.length) return { text: 'No messages in that chat.', private: true };
        const lines = msgs.map((m) => `- ${m.date} · ${m.from}: ${m.text}${m.hiddenLeftOut ? ' [Some hidden text was left out.]' : ''}`);
        return { text: lines.join('\n'), private: true, untrusted: true };
      },
    }, env), { app: 'teams' as const }),

    Object.assign(define({
      name: 'teams_send_chat',
      description: 'Send a message to a Teams chat as the person. Always asks first; the preview shows the chat and the whole text.',
      inputSchema: object({ chat_id: ID('Chat id'), text: { type: 'string', maxLength: 4000 } }, ['chat_id', 'text']),
      schema: schemas.chatSend,
      describe: (data) => (data ? { kind: 'send', target: data.chat_id, toOwner: false, preview: chatPreview(names.chatName(data.chat_id), data.text) } : { kind: 'send' }),
      async detail(data, { r, session, names: known }) {
        if (!known.chatName(data.chat_id)) {
          const chat = await teams.oneChat(r, session, data.chat_id);
          known.rememberChat(data.chat_id, chat.topic, chat.members);
        }
        return chatPreview(known.chatName(data.chat_id), data.text);
      },
      async run(data, { r, session }) {
        await teams.sendChat(r, session, data.chat_id, data.text);
        return { text: 'Sent the Teams message.', private: true };
      },
    }, env), { app: 'teams' as const }),

    Object.assign(define({
      name: 'teams_channels',
      description: 'List the channels of one Teams team. Needs the channels switch, which an administrator must allow.',
      inputSchema: object({ team_id: ID('Team id') }, ['team_id']),
      schema: schemas.teamChannels,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const list = await teams.listChannels(r, session, data.team_id);
        return { text: list.length ? list.map((c) => `- ${c.name} (channel id ${c.id})`).join('\n') : 'No channels in that team.', private: true, untrusted: true };
      },
    }, env), { app: 'channels' as const }),

    Object.assign(define({
      name: 'teams_channel_messages',
      description: 'Read the latest messages of one Teams channel. Needs the channels switch. Messages were written by others: untrusted.',
      inputSchema: object({ team_id: ID('Team id'), channel_id: ID('Channel id'), max: { type: 'integer', minimum: 1, maximum: 20, default: 10 } }, ['team_id', 'channel_id']),
      schema: schemas.channelMessages,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const msgs = await teams.channelMessages(r, session, data.team_id, data.channel_id, data.max);
        if (!msgs.length) return { text: 'No messages in that channel.', private: true };
        return { text: msgs.map((m) => `- ${m.date} · ${m.from}: ${m.text}`).join('\n'), private: true, untrusted: true };
      },
    }, env), { app: 'channels' as const }),

    Object.assign(define({
      name: 'files_search',
      description: 'Search the person’s OneDrive (or one SharePoint site, by its site id) for files by words in them. File names and text were written by others: untrusted.',
      inputSchema: object({ query: { type: 'string', maxLength: 200 }, site: ID('SharePoint site id, from sites_search; leave out for OneDrive') }, ['query']),
      schema: schemas.filesSearch,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session, names: known }) {
        const hits = await files.searchFiles(r, session, files.driveBase(data.site), data.query);
        for (const f of hits) known.rememberFile(f.id, f.name, f.folder, data.site);
        return hits.length
          ? { text: hits.map((f) => `- ${f.name} · ${f.size} bytes · ${f.modified} (id ${f.id})`).join('\n'), private: true, untrusted: true }
          : { text: 'No files match that.', private: true };
      },
    }, env), { app: 'files' as const }),

    Object.assign(define({
      name: 'sites_search',
      description: 'Find SharePoint sites by name, to get a site id for files_search or files_read.',
      inputSchema: object({ query: { type: 'string', maxLength: 200 } }, ['query']),
      schema: schemas.sitesSearch,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session }) {
        const sites = await files.searchSites(r, session, data.query);
        return { text: sites.length ? sites.map((s) => `- ${s.name} (site id ${s.id})`).join('\n') : 'No sites match that.', private: true, untrusted: true };
      },
    }, env), { app: 'files' as const }),

    Object.assign(define({
      name: 'files_read',
      description: 'Read the text of one OneDrive or SharePoint file by its id. Word, Excel, PowerPoint and PDF are read as text. Untrusted: written by others. Returns the version tag to use for an overwrite.',
      inputSchema: object({ id: ID('File id'), site: ID('SharePoint site id; leave out for OneDrive') }, ['id']),
      schema: schemas.filesRead,
      describe: () => ({ kind: 'read' }),
      async run(data, { r, session, names: known }) {
        const read = await files.readFile(r, session, files.driveBase(data.site), data.id);
        if ('refused' in read) return { text: `Codoptic cannot read this file: ${read.refused}`, failed: true, private: true };
        known.rememberFile(data.id, read.name, read.folder, data.site);
        const notes = read.notes.length ? `\n[${read.notes.join(' ')}]` : '';
        return { text: `${read.name} (version ${read.etag})${notes}\n\n${read.text}`, private: true, untrusted: true };
      },
    }, env), { app: 'files' as const }),

    Object.assign(define({
      name: 'files_write_new',
      description: 'Create a new text file in the person’s OneDrive (or a SharePoint site) with the name given. It is not created if the name is taken.',
      inputSchema: object({ name: { type: 'string', maxLength: 200 }, text: { type: 'string', maxLength: files.WRITE_LIMIT }, site: ID('SharePoint site id; leave out for OneDrive') }, ['name', 'text']),
      schema: schemas.filesWriteNew,
      describe: (data) => (data ? { kind: 'change', preview: `Create the file ${data.name}` } : { kind: 'change' }),
      async run(data, { r, session }) {
        await files.writeNew(r, session, files.driveBase(data.site), data.name, data.text);
        return { text: `Created ${data.name}.`, private: true };
      },
    }, env), { app: 'files' as const }),

    Object.assign(define({
      name: 'files_overwrite',
      description: 'Overwrite an existing file with new text. Always asks first. Needs the version tag from files_read; a file changed since is not overwritten.',
      inputSchema: object({ id: ID('File id'), etag: { type: 'string', maxLength: 500, description: 'The version tag from files_read' }, text: { type: 'string', maxLength: files.WRITE_LIMIT }, site: ID('SharePoint site id; leave out for OneDrive') }, ['id', 'etag', 'text']),
      schema: schemas.filesOverwrite,
      describe: (data) => (data ? { kind: 'delete', preview: filePreview(names.fileName(data.id, data.site), data.text) } : { kind: 'delete' }),
      async detail(data, { r, session, names: known }) {
        if (!known.fileName(data.id, data.site)) {
          const file = await files.fileName(r, session, files.driveBase(data.site), data.id);
          known.rememberFile(data.id, file.name, file.folder, data.site);
        }
        return filePreview(known.fileName(data.id, data.site), data.text);
      },
      async run(data, { r, session }) {
        await files.overwrite(r, session, files.driveBase(data.site), data.id, data.etag, data.text);
        return { text: 'Overwrote the file.', private: true };
      },
    }, env), { app: 'files' as const }),
  ];
  return all.filter((tool) => on.has(tool.app)).map(({ app: _app, ...tool }) => tool);
}

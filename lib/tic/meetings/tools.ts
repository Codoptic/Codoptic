import os from 'node:os';
import { chatTurnWithTools } from '@/lib/agent/providers';
import { appleTools } from '../connectors/apple';
import { googleTools } from '../connectors/google';
import { ensureLocalModel } from '../localServer';
import { localSession } from '../model';
import { readSettings } from '../settings';
import { object, text, type TicTool, type ToolAction, type ToolContext, type ToolOutcome } from '../tool';
import { TIC_USAGE_PROJECT } from '../types';
import { findEvent, recentMail, type EventFacts } from './live';
import { appsOn } from '@/lib/google/scopes';
import { followUpPrompt, followUpsText, parseFollowUps, plain, prepNote, readMeetings, readTranscript, saveMeeting, validateFollowUps, type Drafted } from './notes';

/** Runs a prompt on a model on this Mac only. Null when no such model is running: a cloud model never reads a transcript. */
export type LocalComplete = (ticId: string, prompt: string) => Promise<string | null>;

export const localComplete: LocalComplete = async (ticId, prompt) => {
  const settings = await readSettings(ticId);
  const choice = { endpoint: settings.localEndpoint, model: settings.localModel };
  const session = (await localSession(choice)) ?? ((await ensureLocalModel()) ? await localSession(choice) : null);
  if (!session) return null;
  const turn = await chatTurnWithTools(session, [{ role: 'user', content: prompt }], [], {
    maxTokens: 1_200,
    usage: { kind: 'chat', agent: 'codoptic', project: TIC_USAGE_PROJECT },
  });
  return turn.text.trim() || null;
};

export interface MeetingDeps {
  /** The Tic these tools belong to: the approval question reads its drafts. */
  ticId?: string;
  complete?: LocalComplete;
  /** The calendar event with this title, read from the calendar. */
  event?: (ticId: string, title: string) => Promise<EventFacts | undefined>;
  /** Recent mail with one address, one line each. */
  mail?: (ticId: string, address: string) => Promise<string[]>;
  home?: string;
  now?: () => number;
  /** The mail tool a draft is sent through. Tests pass a fake; by default the mail the person turned on. */
  sender?: (ticId: string) => Promise<TicTool | undefined>;
}

const NEEDS_LOCAL = 'This needs the model on this Mac, because it involves private meeting words, and that model is not running. Start it, then ask again.';
const URL_IN = /https?:\/\/[^\s)"'>]+/g;
const WHEN = (start: string, end: string): string => {
  const at = (value: string) => new Date(value).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  return start ? `${at(start)}${end ? ` to ${new Date(end).toLocaleTimeString('en-AU', { hour: 'numeric', minute: '2-digit' })}` : ''}` : '';
};

/** The send tool of the mail account the person turned on: Gmail first, then Mac Mail. */
async function defaultSender(ticId: string): Promise<TicTool | undefined> {
  const settings = await readSettings(ticId);
  if (settings.google?.on === true && appsOn(settings.google?.apps).includes('gmail')) return googleTools(true, {}, settings.google?.apps).find((item) => item.spec.name === 'gmail_send');
  if (settings.apple?.on === true) return appleTools(true).find((item) => item.spec.name === 'mail_send');
  return undefined;
}

/** The meeting tools: a preparation note from the calendar, follow-ups from a transcript, and drafts sent only with a yes. */
export function meetingTools(deps: MeetingDeps = {}): TicTool[] {
  const complete = deps.complete ?? localComplete;
  const event = deps.event ?? (async (ticId: string, title: string) => findEvent(ticId, title, Date.now()));
  const mail = deps.mail ?? recentMail;
  const home = deps.home ?? os.homedir();

  const prep: TicTool = {
    spec: {
      name: 'meeting_prep',
      description: 'A short note before a meeting: who is in it, where and when, what the invitation says, recent mail with them, what was said last time with the same title, open points and documents. Only what the calendar, mail, the notes the person gave, or Tic’s saved notes hold; anything missing is said so.',
      inputSchema: object({
        title: { type: 'string', maxLength: 200 },
        when: { type: 'string', maxLength: 120, description: 'When it is, in words, if there is no calendar event.' },
        people: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 30, description: 'Optional. Who is in it, when the calendar does not say.' },
        notes: { type: 'string', maxLength: 5_000, description: 'Optional. Notes or an agenda the person gave.' },
      }, ['title']),
    },
    describe: (): ToolAction => ({ kind: 'read' }),
    async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
      const title = text(input.title, 200);
      if (!title) return { text: 'Give the meeting’s name.', failed: true, private: true };
      const facts = await event(context.ticId, title).catch(() => undefined);
      const earlier = (await readMeetings(context.ticId)).filter((item) => plain(item.title) === plain(title)).sort((a, b) => b.at - a.at)[0];
      const typed = Array.isArray(input.people) ? input.people.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean) : [];
      const people = typed.length ? typed : facts?.guests;
      const mailLines: string[] = [];
      let mailProblem: string | undefined;
      for (const address of (facts?.guests ?? []).slice(0, 5)) {
        try {
          for (const line of await mail(context.ticId, address)) mailLines.push(`${address}: ${line}`);
        } catch (error) {
          mailProblem = (error as Error).message;
          break;
        }
      }
      const notes = [text(input.notes, 5_000), facts?.notes ?? ''].filter(Boolean).join('\n');
      const documents = notes.match(URL_IN) ?? [];
      return {
        text: prepNote({
          title: facts?.title || title,
          when: facts ? WHEN(facts.start, facts.end) : text(input.when, 120) || undefined,
          people,
          last: earlier,
          documents,
          location: facts?.location || undefined,
          invitationNotes: facts?.notes ? facts.notes.slice(0, 500) : undefined,
          mail: mailLines,
          mailProblem,
        }),
        private: true,
        untrusted: true,
      };
    },
  };

  const followUps: TicTool = {
    spec: {
      name: 'meeting_followups',
      description: 'Decisions, actions with owner and due date, open questions and draft follow-ups from a transcript or notes. Give the words pasted, or the path of a text file in the home folder. Each point keeps its words; anything not said is "not said". Drafts are never sent here: each waits for a yes through meeting_send_draft.',
      inputSchema: object({
        title: { type: 'string', maxLength: 200 },
        transcript: { type: 'string', maxLength: 60_000, description: 'The transcript or notes, pasted.' },
        file: { type: 'string', maxLength: 500, description: 'Or the path of a text transcript inside the home folder, such as ~/Downloads/meeting.txt.' },
      }, ['title']),
    },
    describe: (): ToolAction => ({ kind: 'read' }),
    async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
      const title = text(input.title, 200) || 'Meeting';
      let transcript = typeof input.transcript === 'string' ? input.transcript : '';
      if (!transcript.trim() && typeof input.file === 'string' && input.file.trim()) {
        try {
          transcript = await readTranscript(input.file.trim(), home);
        } catch (error) {
          return { text: (error as Error).message, failed: true, private: true };
        }
      }
      if (!transcript.trim()) return { text: 'Give the transcript or notes, pasted or as a file.', failed: true, private: true };
      const reply = await complete(context.ticId, followUpPrompt(title, transcript));
      if (reply === null) return { text: NEEDS_LOCAL, failed: true, private: true };
      const raw = parseFollowUps(reply);
      if (!raw) return { text: 'The model on this Mac did not return follow-ups I can check. Try again with a shorter transcript.', failed: true, private: true };
      const result = validateFollowUps(transcript, raw);
      await saveMeeting(context.ticId, { title, at: Date.now(), decisions: result.decisions, actions: result.actions, openQuestions: result.openQuestions, documents: [], drafts: result.drafts });
      const numbered = result.drafts.length ? `\nSay “send draft 1 for ${title}” to send one, after its own question.` : '';
      const reminders = result.actions.some((item) => item.owner !== 'not said') ? '\nWant a reminder for an action that is yours? Say so and Tic will set it.' : '';
      return { text: `${followUpsText(title, result)}${numbered}${reminders}`, private: true, untrusted: true };
    },
  };

  /** The draft to send: the number in the latest meeting with that title. */
  const draftFor = async (ticId: string, input: Record<string, unknown>): Promise<{ draft: Drafted; title: string } | undefined> => {
    const title = text(input.title, 200);
    const meeting = (await readMeetings(ticId)).filter((item) => plain(item.title) === plain(title)).sort((a, b) => b.at - a.at)[0];
    const index = Math.floor(Number(input.index));
    const draft = meeting?.drafts?.[index - 1];
    return draft ? { draft, title: meeting!.title } : undefined;
  };

  const sendDraft: TicTool = {
    spec: {
      name: 'meeting_send_draft',
      description: 'Send one draft follow-up from a meeting’s follow-ups, by its number, through the usual mail tool. It asks first, as any message does.',
      inputSchema: object({ title: { type: 'string', maxLength: 200 }, index: { type: 'integer', minimum: 1, maximum: 50 } }, ['title', 'index']),
    },
    describe: (): ToolAction => ({ kind: 'send', preview: 'Send a follow-up draft from a meeting.' }),
    async assess(input: Record<string, unknown>): Promise<ToolAction> {
      // The question shows who it goes to and what it says, so the person answers for the real message.
      const found = deps.ticId ? await draftFor(deps.ticId, input) : undefined;
      if (!found) return { kind: 'send', preview: 'Send a follow-up draft from a meeting.' };
      return { kind: 'send', target: found.draft.to, toOwner: false, preview: `Send this follow-up for “${found.title}”\nTo: ${found.draft.to}\nSubject: ${found.draft.subject}\n\n${found.draft.body}` };
    },
    async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
      const found = await draftFor(context.ticId, input);
      if (!found) return { text: 'No draft with that number for that meeting.', failed: true, private: true };
      const sender = deps.sender ? await deps.sender(context.ticId) : await defaultSender(context.ticId);
      if (!sender) return { text: 'No mail account is on, so the draft was not sent.', failed: true, private: true };
      const to = found.draft.to === 'not said' ? [] : [found.draft.to];
      if (!to.length) return { text: 'The draft has no address it was written for, so it was not sent. Name who it is for.', failed: true, private: true };
      return sender.run({ to, subject: found.draft.subject, body: found.draft.body }, context);
    },
  };

  return [prep, followUps, sendDraft];
}

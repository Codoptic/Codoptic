import { chatTurnWithTools } from '@/lib/agent/providers';
import { ensureLocalModel } from '../localServer';
import { localSession } from '../model';
import { readSettings } from '../settings';
import { object, text, type TicTool, type ToolAction, type ToolContext, type ToolOutcome } from '../tool';
import { TIC_USAGE_PROJECT } from '../types';
import { followUpPrompt, followUpsText, parseFollowUps, plain, prepNote, readMeetings, saveMeeting, validateFollowUps } from './notes';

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

const NEEDS_LOCAL = 'This needs the model on this Mac, because it involves private meeting words, and that model is not running. Start it, then ask again.';
const URL_IN = /https?:\/\/[^\s)"'>]+/g;

/** The meeting tools: a preparation note before a meeting, and follow-ups from a transcript. Drafts are never sent here. */
export function meetingTools(deps: { complete?: LocalComplete } = {}): TicTool[] {
  const complete = deps.complete ?? localComplete;

  const prep: TicTool = {
    spec: {
      name: 'meeting_prep',
      description: 'A short note before a meeting: who is in it, what was said last time with the same title, open points and documents. Only what the person gave or Tic saved; anything missing is said so. Give the notes the person has, if any.',
      inputSchema: object({
        title: { type: 'string', maxLength: 200 },
        when: { type: 'string', maxLength: 120, description: 'When it is, in words, for the note.' },
        people: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 30 },
        notes: { type: 'string', maxLength: 5_000, description: 'The meeting’s notes or agenda, as the person gave them.' },
      }, ['title']),
    },
    describe: (): ToolAction => ({ kind: 'read' }),
    async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
      const title = text(input.title, 200);
      if (!title) return { text: 'Give the meeting’s name.', failed: true, private: true };
      const earlier = (await readMeetings(context.ticId)).filter((item) => plain(item.title) === plain(title)).sort((a, b) => b.at - a.at)[0];
      const notes = text(input.notes, 5_000);
      const people = Array.isArray(input.people) ? input.people.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean) : undefined;
      const documents = notes.match(URL_IN) ?? [];
      return {
        text: prepNote({ title, when: text(input.when, 120) || undefined, people, last: earlier, documents }),
        private: true,
      };
    },
  };

  const followUps: TicTool = {
    spec: {
      name: 'meeting_followups',
      description: 'Decisions, actions with owner and due date, open questions and draft follow-ups from a transcript or notes the person gives. Each point keeps its words; anything not said is "not said". Drafts are never sent: each waits for a yes.',
      inputSchema: object({
        title: { type: 'string', maxLength: 200 },
        transcript: { type: 'string', maxLength: 60_000, description: 'The transcript or notes, as the person gave them.' },
      }, ['title', 'transcript']),
    },
    describe: (): ToolAction => ({ kind: 'read' }),
    async run(input: Record<string, unknown>, context: ToolContext): Promise<ToolOutcome> {
      const title = text(input.title, 200);
      const transcript = typeof input.transcript === 'string' ? input.transcript : '';
      if (!transcript.trim()) return { text: 'Give the transcript or notes first.', failed: true, private: true };
      const reply = await complete(context.ticId, followUpPrompt(title || 'Meeting', transcript));
      if (reply === null) return { text: NEEDS_LOCAL, failed: true, private: true };
      const raw = parseFollowUps(reply);
      if (!raw) return { text: 'The model on this Mac did not return follow-ups I can check. Try again with a shorter transcript.', failed: true, private: true };
      const result = validateFollowUps(transcript, raw);
      await saveMeeting(context.ticId, { title: title || 'Meeting', at: Date.now(), decisions: result.decisions, actions: result.actions, openQuestions: result.openQuestions, documents: [] });
      const reminders = result.actions.some((item) => item.owner !== 'not said') ? '\nWant a reminder for an action that is yours? Say so and Tic will set it.' : '';
      return { text: `${followUpsText(title || 'Meeting', result)}${reminders}`, private: true, untrusted: true };
    },
  };

  return [prep, followUps];
}

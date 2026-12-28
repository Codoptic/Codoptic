/** Everything the Mac page and the phone can ask of Tic, checked in one place. */
import { z } from 'zod';
import { TimingSchema } from '@/lib/code-space/runtime/schedules/timing';
import { clearBriefPreferences, createRoutine, removeRoutine, runRoutineNow, setRoutineChannel, setRoutineEnabled } from './routines';
import { addPolicy, answer, changeSettings, confirmMemory, editMemory, finishTask, forgetMemory, rateTic, redirect, removePolicy, removeRule, removeTask, runRoutine, say, startFresh, stop, ticConversation, ticExport, ticView, unqueue } from './service';
import { RULE_KINDS } from './policy';
import { TicSettingsSchema } from './settings';
import { AttachmentRefSchema, composeMessage, discardStaged } from './attachments';
import { TIC_FILES_MAX } from '@/components/tic/attachFormat';
import { removeTic, saveTic } from './store';
import { FEEDBACK_REASON_MAX, type Via, ROUTINE_CHANNELS } from './types';
import { removeWatch } from './watches';

const id = z.string().regex(/^[a-z0-9_-]{1,64}$/i);
const colour = z.enum(['blue', 'violet', 'teal', 'amber', 'rose', 'green']);

export const TicActionSchema = z.discriminatedUnion('do', [
  // Words may be empty when files come with them: the message is then only the files.
  z.object({ do: z.literal('say'), tic: id, text: z.string().trim().max(20_000), attachments: z.array(AttachmentRefSchema).max(TIC_FILES_MAX).optional() }).strict(),
  // Change direction: stops the run and makes these words the next to run, ahead of anything queued.
  z.object({ do: z.literal('redirect'), tic: id, text: z.string().trim().max(20_000), attachments: z.array(AttachmentRefSchema).max(TIC_FILES_MAX).optional() }).strict(),
  z.object({ do: z.literal('stop'), tic: id }).strict(),
  z.object({ do: z.literal('unqueue'), tic: id, id }).strict(),
  // A private chat: nothing learned or remembered from it, and it is left out of history and search.
  z.object({ do: z.literal('fresh'), tic: id, private: z.boolean().optional() }).strict(),
  z.object({ do: z.literal('answer'), tic: id, approval: id, yes: z.boolean(), remember: z.boolean().optional() }).strict(),
  // A good or bad mark on one of Tic's replies (null clears it). The reason is the person's own words, for bad only.
  z.object({ do: z.literal('feedback'), tic: id, entry: id, rating: z.enum(['good', 'bad']).nullable(), reason: z.string().max(FEEDBACK_REASON_MAX).optional() }).strict(),
  // Who Tic talks to on Telegram or by mail, and the Google sign-in, are set only by their own pages on the Mac.
  z.object({ do: z.literal('settings'), tic: id, change: TicSettingsSchema.omit({ telegram: true, email: true, google: true }).extend({ dailyTokens: TicSettingsSchema.shape.dailyTokens.unwrap().nullable() }).partial() }).strict(),
  z.object({ do: z.literal('saveTic'), tic: id.optional(), name: z.string().trim().min(1).max(40), colour, about: z.string().max(4_000) }).strict(),
  z.object({ do: z.literal('removeTic'), tic: id }).strict(),
  z.object({ do: z.literal('memory.forget'), tic: id, id }).strict(),
  z.object({ do: z.literal('memory.edit'), tic: id, id, text: z.string().trim().min(1).max(2_000) }).strict(),
  z.object({ do: z.literal('memory.confirm'), tic: id, id }).strict(),
  z.object({ do: z.literal('task.done'), tic: id, id, done: z.boolean() }).strict(),
  z.object({ do: z.literal('task.remove'), tic: id, id }).strict(),
  z.object({ do: z.literal('rule.remove'), tic: id, tool: z.string().max(80), target: z.string().max(300) }).strict(),
  // The person's own rule for one tool or one kind. Never a kind that is refused outright, and only the app sends these.
  z.object({
    do: z.literal('policy.add'), tic: id,
    scope: z.union([z.object({ tool: z.string().regex(/^[a-z0-9_]{1,80}$/i) }).strict(), z.object({ kind: z.enum(RULE_KINDS) }).strict()]),
    effect: z.enum(['allow', 'ask', 'never']),
  }).strict(),
  z.object({ do: z.literal('policy.remove'), tic: id, id }).strict(),
  z.object({ do: z.literal('routine.create'), tic: id, title: z.string().trim().min(1).max(80), instruction: z.string().trim().min(1).max(2_000), timing: TimingSchema, reminder: z.boolean().optional(), channel: z.enum(ROUTINE_CHANNELS).optional() }).strict(),
  z.object({ do: z.literal('routine.channel'), tic: id, id, channel: z.enum(ROUTINE_CHANNELS) }).strict(),
  z.object({ do: z.literal('routine.enable'), tic: id, id, enabled: z.boolean() }).strict(),
  z.object({ do: z.literal('routine.remove'), tic: id, id }).strict(),
  z.object({ do: z.literal('routine.run'), tic: id, id }).strict(),
  // Clears one reason given for a thumbs-down on a morning brief, or all of them when no id is sent.
  z.object({ do: z.literal('brief.preferences.clear'), tic: id, id: id.optional() }).strict(),
  z.object({ do: z.literal('watch.remove'), tic: id, id }).strict(),
]);

export type TicAction = z.infer<typeof TicActionSchema>;
export type TicReply = { ok: true; tic?: string; queued?: boolean; returned?: string[] } | { ok: false; error: string };

export async function performTicAction(action: TicAction, via: Extract<Via, 'phone' | 'mac'>): Promise<TicReply> {
  try {
    switch (action.do) {
      // Sent while Tic is busy, the message waits its turn: the reply says so.
      case 'say':
      case 'redirect': {
        const composed = await composeMessage(action.tic, action.text, action.attachments ?? [], { via });
        const sent = action.do === 'redirect' ? await redirect(action.tic, composed.text, via) : await say(action.tic, composed.text, via);
        // The uploads are removed only once the message has gone in, so a refused send can be tried again.
        await discardStaged(action.tic, composed.used);
        return { ok: true, queued: sent.queued };
      }
      case 'stop': return { ok: true, returned: await stop(action.tic) };
      case 'unqueue': await unqueue(action.tic, action.id); return { ok: true };
      case 'fresh': await startFresh(action.tic, action.private === true); return { ok: true };
      case 'answer': {
        const done = await answer(action.tic, action.approval, action.yes, action.remember === true, via);
        return done.ok ? { ok: true } : { ok: false, error: done.why ?? 'It could not be done.' };
      }
      case 'feedback': return rateTic(action.tic, action.entry, action.rating, action.reason);
      case 'settings': await changeSettings(action.tic, action.change); return { ok: true };
      case 'saveTic': return { ok: true, tic: (await saveTic({ id: action.tic, name: action.name, colour: action.colour, about: action.about })).id };
      case 'removeTic': await removeTic(action.tic); return { ok: true };
      case 'memory.forget': await forgetMemory(action.tic, action.id); return { ok: true };
      case 'memory.edit': await editMemory(action.tic, action.id, action.text); return { ok: true };
      case 'memory.confirm': await confirmMemory(action.tic, action.id); return { ok: true };
      case 'task.done': await finishTask(action.tic, action.id, action.done); return { ok: true };
      case 'task.remove': await removeTask(action.tic, action.id); return { ok: true };
      case 'rule.remove': await removeRule(action.tic, action.tool, action.target); return { ok: true };
      case 'policy.add': await addPolicy(action.tic, action.scope, action.effect); return { ok: true };
      case 'policy.remove': await removePolicy(action.tic, action.id); return { ok: true };
      case 'routine.create': await createRoutine(action.tic, { kind: action.reminder ? 'reminder' : 'routine', title: action.title, instruction: action.instruction, timing: action.timing, ...(action.channel ? { channel: action.channel } : {}) }); return { ok: true };
      case 'routine.channel': await setRoutineChannel(action.tic, action.id, action.channel); return { ok: true };
      case 'routine.enable': await setRoutineEnabled(action.tic, action.id, action.enabled); return { ok: true };
      case 'routine.remove': await removeRoutine(action.tic, action.id); return { ok: true };
      case 'routine.run': void runRoutineNow(action.tic, action.id, runRoutine).catch(() => undefined); return { ok: true };
      case 'brief.preferences.clear': await clearBriefPreferences(action.tic, action.id); return { ok: true };
      case 'watch.remove': await removeWatch(action.tic, action.id); return { ok: true };
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : 'It could not be done.' };
  }
}

/** The export as a file download. Used by the Mac page and the phone, both of which ask with ?export=1. */
export async function ticExportResponse(wanted?: string): Promise<Response> {
  const exported = await ticExport(wanted);
  return new Response(exported.markdown, {
    headers: {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': `attachment; filename="${exported.fileName}"`,
      'cache-control': 'no-store',
    },
  });
}

export { ticConversation, ticView };

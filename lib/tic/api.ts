/** Everything the Mac page and the phone can ask of Tic, checked in one place. */
import { answerOnScreen } from './serverQuestions';
import { z } from 'zod';
import { TimingSchema } from '@/lib/code-space/runtime/schedules/timing';
import { importAgentFile, restoreAgentVersion, setAgentPaused, setAgentServers, takeBackAgreement, dropAgent } from './agents/agentActions';
import { saveConnectionToken } from './connectors/remoteServer';
import { listConnections, removeConnection, testConnection } from './connectors/connections';
import { startSignIn } from './connectors/signIn';
import { startExample } from './agents/gallery';
import { defaultConnectDeps } from './tools/connectServer';
import { defaultTokenStore } from '@/lib/code-space/runtime/mcp/oauth';
import { clearBriefPreferences, createRoutine, removeRoutine, runRoutineNow, setRoutineChannel, setRoutineEnabled } from './routines';
import { addPolicy, answer, changeSettings, confirmMemory, draftHowTo, draftRecordedHowTo, editMemory, finishTask, forgetMemory, rateTic, redirect, restoreMemory, removePolicy, removeRule, removeTask, runRoutine, say, startFresh, stop, ticConversation, ticExport, ticView, unqueue, compareAgentNow } from './service';
import { RULE_KINDS } from './policy';
import { TicSettingsSchema } from './settings';
import { AttachmentRefSchema, composeMessage, discardStaged } from './attachments';
import { TIC_FILES_MAX } from '@/components/tic/attachFormat';
import { removeTic, saveTic } from './store';
import { FEEDBACK_REASON_MAX, type Via, ROUTINE_CHANNELS } from './types';
import { removeWatch } from './watches';
import { editSkill, keepSkill, removeSkill } from './skills';
import { asksToWatch, discardRecording, offerRecording, RecordingError, startRecording, stopRecording, writeSteps, type RecordingView, type SharedTab } from './skillRecording';
import { forgetLearned, keepLearned } from './learn';
import { continueJob, listJobs, stopJob } from './jobs';
import { offerUndo, undoMemory } from './memoryUndo';
import { dropHandsTo } from './service';
import type { SkillWordsShape } from './skillFacts';
import { plainWords } from './plainWords';
import { pauseRule, pauseWatch, putBackTidyUp, resumeRule, resumeWatch, stopRule } from './watchingActions';

const id = z.string().regex(/^[a-z0-9_-]{1,64}$/i);
// What an app card left for the model (its framed text, made on the screen). It goes to the model as hidden text from outside, never as the person's words.
const CardLineSchema = z.string().max(24_000);
const colour = z.enum(['blue', 'violet', 'teal', 'amber', 'rose', 'green']);

export const TicActionSchema = z.discriminatedUnion('do', [
  // Words may be empty when files come with them: the message is then only the files.
  // A saved how-to may be chosen for the message; with it, the words may be empty.
  // clientId: the screen's own id for the message, shown until the server's data holds it.
  z.object({ do: z.literal('say'), tic: id, text: z.string().trim().max(20_000), attachments: z.array(AttachmentRefSchema).max(TIC_FILES_MAX).optional(), skill: id.optional(), heard: z.string().trim().max(20_000).optional(), clientId: id.optional(), card: CardLineSchema.optional() }).strict(),
  // Change direction: stops the run and makes these words the next to run, ahead of anything queued.
  z.object({ do: z.literal('redirect'), tic: id, text: z.string().trim().max(20_000), attachments: z.array(AttachmentRefSchema).max(TIC_FILES_MAX).optional(), skill: id.optional(), clientId: id.optional(), card: CardLineSchema.optional() }).strict(),
  z.object({ do: z.literal('stop'), tic: id }).strict(),
  z.object({ do: z.literal('unqueue'), tic: id, id }).strict(),
  // A private chat: nothing learned or remembered from it, and it is left out of history and search.
  z.object({ do: z.literal('fresh'), tic: id, private: z.boolean().optional() }).strict(),
  // Several recipients: the ones still ticked. Only people shown in the request may be picked; the server checks.
  // A tool server's question on the Tic screen: the values as typed (checked again by the server), or skip or stop.
  z.object({ do: z.literal('question'), tic: id, question: z.number().int().positive().max(1_000_000), outcome: z.enum(['accept', 'skip', 'stop']), values: z.record(z.string().max(64), z.union([z.string().max(1024), z.number(), z.boolean()])).optional() }).strict(),
  z.object({ do: z.literal('answer'), tic: id, approval: id, yes: z.boolean(), remember: z.boolean().optional(), only: z.array(z.string().trim().max(320)).max(50).optional() }).strict(),
  // A good or bad mark on one of Tic's replies (null clears it). The reason is the person's own words, for bad only.
  z.object({ do: z.literal('feedback'), tic: id, entry: id, rating: z.enum(['good', 'bad']).nullable(), reason: z.string().max(FEEDBACK_REASON_MAX).optional() }).strict(),
  // Who Tic talks to on Telegram or by mail, and the Google sign-in, are set only by their own pages on the Mac.
  z.object({ do: z.literal('settings'), tic: id, change: TicSettingsSchema.omit({ telegram: true, slack: true, whatsapp: true, email: true, google: true }).extend({ dailyTokens: TicSettingsSchema.shape.dailyTokens.unwrap().nullable() }).partial() }).strict(),
  z.object({ do: z.literal('saveTic'), tic: id.optional(), name: z.string().trim().min(1).max(40), colour, about: z.string().max(4_000) }).strict(),
  z.object({ do: z.literal('removeTic'), tic: id }).strict(),
  z.object({ do: z.literal('memory.forget'), tic: id, id }).strict(),
  z.object({ do: z.literal('memory.edit'), tic: id, id, text: z.string().trim().min(1).max(2_000) }).strict(),
  z.object({ do: z.literal('memory.confirm'), tic: id, id }).strict(),
  z.object({ do: z.literal('memory.restore'), tic: id, id }).strict(),
  // Takes back the latest change to memory, by the token the view offered. Only that token, never a memory id.
  z.object({ do: z.literal('memory.undo'), tic: id, token: z.string().regex(/^[a-f0-9]{32}$/) }).strict(),
  // A fact Tic learned from the person's words: kept (confirmed) or forgotten (removed, and not learned again from its messages).
  z.object({ do: z.literal('learned.keep'), tic: id, id }).strict(),
  z.object({ do: z.literal('learned.forget'), tic: id, id }).strict(),
  z.object({ do: z.literal('task.done'), tic: id, id, done: z.boolean() }).strict(),
  z.object({ do: z.literal('task.remove'), tic: id, id }).strict(),
  // The job page: Stop a running job, or Continue one a restart stopped (refused with words when it is not safe to run again).
  z.object({ do: z.literal('job.stop'), tic: id, id: z.string().min(1).max(80) }).strict(),
  z.object({ do: z.literal('job.continue'), tic: id, id: z.string().min(1).max(80) }).strict(),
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
  z.object({ do: z.literal('agent.pause'), tic: id, paused: z.boolean() }).strict(),
  z.object({ do: z.literal('agent.compare'), tic: id, runs: z.number().int().min(1).max(10).optional() }).strict(),
  z.object({ do: z.literal('agent.takeBack'), tic: id }).strict(),
  z.object({ do: z.literal('agent.import'), tic: id, text: z.string().min(1).max(64_000), acknowledged: z.boolean() }).strict(),
  z.object({ do: z.literal('agent.remove'), tic: id }).strict(),
  // Connections belong to the person, not to one Tic. `tic` is the Tic whose screen sent it, and is not used.
  z.object({ do: z.literal('connection.token'), tic: id, name: z.string().min(1).max(40), token: z.string().min(1).max(4096) }).strict(),
  z.object({ do: z.literal('connection.test'), tic: id, name: z.string().min(1).max(40) }).strict(),
  z.object({ do: z.literal('connection.signin'), tic: id, name: z.string().min(1).max(40) }).strict(),
  z.object({ do: z.literal('agent.example'), tic: id, id: z.string().min(1).max(40) }).strict(),
  z.object({ do: z.literal('agent.servers'), tic: id, servers: z.array(z.string().min(1).max(40)).max(10) }).strict(),
  z.object({ do: z.literal('connection.remove'), tic: id, name: z.string().min(1).max(40) }).strict(),
  z.object({ do: z.literal('agent.restore'), tic: id, version: z.number().int().min(1).max(100_000) }).strict(),
  // Clears one reason given for a thumbs-down on a morning brief, or all of them when no id is sent.
  z.object({ do: z.literal('brief.preferences.clear'), tic: id, id: id.optional() }).strict(),
  z.object({ do: z.literal('watch.remove'), tic: id, id }).strict(),
  // The Watching list: pause and resume a watch or a keep-tidy rule, stop a rule, and put a tidy-up back.
  z.object({ do: z.literal('watch.pause'), tic: id, id }).strict(),
  z.object({ do: z.literal('watch.resume'), tic: id, id }).strict(),
  z.object({ do: z.literal('rule.pause'), tic: id, id }).strict(),
  z.object({ do: z.literal('rule.resume'), tic: id, id }).strict(),
  z.object({ do: z.literal('rule.stop'), tic: id, id }).strict(),
  z.object({ do: z.literal('tidy.putback'), tic: id, run: id }).strict(),
  // Saved how-tos. Drafting writes nothing; only skill.keep (a new one) and skill.edit change the folder, and the limits are checked in lib/tic/skills.ts.
  z.object({ do: z.literal('skill.draft'), tic: id, entry: id }).strict(),
  z.object({ do: z.literal('skill.keep'), tic: id, draft: id, name: z.string().max(400), when: z.string().max(2_000), steps: z.string().max(20_000), private: z.boolean().optional() }).strict(),
  z.object({ do: z.literal('skill.edit'), tic: id, id, name: z.string().max(400), when: z.string().max(2_000), steps: z.string().max(20_000) }).strict(),
  z.object({ do: z.literal('skill.remove'), tic: id, id }).strict(),
  // "Show Tic how": watch one shared tab on this Mac while the person does a task, then check the steps and draft the how-to.
  z.object({ do: z.literal('record.start'), tic: id, browser: z.string().max(20).optional(), tab: z.number().int().min(0).optional() }).strict(),
  z.object({ do: z.literal('record.stop'), tic: id }).strict(),
  z.object({ do: z.literal('record.cancel'), tic: id }).strict(),
  z.object({ do: z.literal('record.write'), tic: id }).strict(),
  z.object({ do: z.literal('record.draft'), tic: id, lines: z.array(z.object({ text: z.string().max(400), varies: z.boolean().optional() }).strict()).max(60) }).strict(),
]);

export type TicAction = z.infer<typeof TicActionSchema>;
export type TicReply =
  | { ok: true; tic?: string; queued?: boolean; returned?: string[]; draft?: SkillDraftView; recording?: RecordingView | null; note?: string; text?: string; url?: string | null }
  | { ok: false; error: string; code?: string; tabs?: SharedTab[] };

/** A drafted how-to on its way to the screen: the words to check, and the flags that Keep will carry. */
export type SkillDraftView = SkillWordsShape & { draft: string; outside: boolean; private: boolean; /** The person chooses at Keep whether it holds private details. */ choosePrivate?: boolean; /** Said when the words could not be written and the steps are kept as recorded. */ note?: string };

export async function performTicAction(action: TicAction, via: Extract<Via, 'phone' | 'mac'>): Promise<TicReply> {
  try {
    switch (action.do) {
      // Sent while Tic is busy, the message waits its turn: the reply says so.
      case 'say':
      case 'redirect': {
        // Asked by the person to be watched: Tic offers the Start card and starts nothing itself.
        if (action.do === 'say' && asksToWatch(action.text)) { await offerRecording(action.tic, action.text, via); return { ok: true, queued: false }; }
        const composed = await composeMessage(action.tic, action.text, action.attachments ?? [], { via });
        const sent = action.do === 'redirect' ? await redirect(action.tic, composed.text, via, action.skill, action.clientId, action.card) : await say(action.tic, composed.text, via, action.skill, action.heard, action.clientId, action.card);
        // The uploads are removed only once the message has gone in, so a refused send can be tried again.
        await discardStaged(action.tic, composed.used);
        return { ok: true, queued: sent.queued };
      }
      case 'stop': return { ok: true, returned: await stop(action.tic) };
      case 'unqueue': await unqueue(action.tic, action.id); return { ok: true };
      case 'fresh': await startFresh(action.tic, action.private === true); return { ok: true };
      case 'question': {
        const outcome = action.outcome === 'accept' ? { action: 'accept' as const, values: action.values ?? {} } : { action: action.outcome === 'skip' ? 'decline' as const : 'cancel' as const };
        const done = answerOnScreen(action.tic, action.question, outcome);
        return done.ok ? { ok: true } : { ok: false, error: done.why };
      }
      case 'answer': {
        const done = await answer(action.tic, action.approval, action.yes, action.remember === true, via, action.only);
        return done.ok ? { ok: true } : { ok: false, error: done.why ?? 'It could not be done.' };
      }
      case 'feedback': return rateTic(action.tic, action.entry, action.rating, action.reason);
      case 'settings': await changeSettings(action.tic, action.change); return { ok: true };
      case 'saveTic': return { ok: true, tic: (await saveTic({ id: action.tic, name: action.name, colour: action.colour, about: action.about })).id };
      case 'removeTic': await dropHandsTo(action.tic); await removeTic(action.tic); return { ok: true };
      case 'memory.forget': await forgetMemory(action.tic, action.id); return { ok: true };
      case 'memory.edit': await editMemory(action.tic, action.id, action.text); return { ok: true };
      case 'memory.confirm': await confirmMemory(action.tic, action.id); return { ok: true };
      case 'memory.restore': await restoreMemory(action.tic, action.id); return { ok: true };
      case 'memory.undo': {
        const undone = await undoMemory(action.tic, action.token);
        return undone.ok ? { ok: true } : { ok: false, error: undone.why };
      }
      case 'learned.keep': await keepLearned(action.tic, action.id); return { ok: true };
      case 'learned.forget': {
        const removed = await forgetLearned(action.tic, action.id);
        if (removed) offerUndo(action.tic, { kind: 'forgotten', item: removed.item, learned: removed.learned }, `Forgot “${removed.item.text}”`);
        return { ok: true };
      }
      case 'task.done': await finishTask(action.tic, action.id, action.done); return { ok: true };
      case 'task.remove': await removeTask(action.tic, action.id); return { ok: true };
      case 'job.stop': await stopJob(action.tic, action.id); return { ok: true };
      case 'job.continue': {
        const job = (await listJobs(action.tic)).find((item) => item.id === action.id);
        if (!job) return { ok: false, error: 'That job is not here any more.' };
        const result = await continueJob(action.tic, job);
        if ('started' in result) return { ok: true };
        const words = {
          changed: 'What it changed is not known, so it has not run again. Tell me if you want it started again.',
          'no-request': 'There is nothing saved to start it again from.',
          'no-restart': 'Tic cannot start this kind of job again yet.',
        } as const;
        return { ok: false, error: words[result.refused] };
      }
      case 'rule.remove': await removeRule(action.tic, action.tool, action.target); return { ok: true };
      case 'policy.add': await addPolicy(action.tic, action.scope, action.effect); return { ok: true };
      case 'policy.remove': await removePolicy(action.tic, action.id); return { ok: true };
      case 'routine.create': await createRoutine(action.tic, { kind: action.reminder ? 'reminder' : 'routine', title: action.title, instruction: action.instruction, timing: action.timing, ...(action.channel ? { channel: action.channel } : {}) }); return { ok: true };
      case 'routine.channel': await setRoutineChannel(action.tic, action.id, action.channel); return { ok: true };
      case 'routine.enable': await setRoutineEnabled(action.tic, action.id, action.enabled); return { ok: true };
      case 'routine.remove': await removeRoutine(action.tic, action.id); return { ok: true };
      case 'routine.run': void runRoutineNow(action.tic, action.id, runRoutine).catch(() => undefined); return { ok: true };
      case 'agent.pause': await setAgentPaused(action.tic, action.paused); return { ok: true };
      case 'agent.compare': return compareAgentNow(action.tic, action.runs ?? 5, via);
      case 'agent.takeBack': await takeBackAgreement(action.tic); return { ok: true };
      case 'agent.import': {
        const imported = await importAgentFile(action.text, action.acknowledged);
        return imported.ok ? { ok: true } : { ok: false, error: imported.reason };
      }
      case 'agent.remove': await dropAgent(action.tic); return { ok: true };
      case 'connection.token': {
        // The person’s own save: the changed definition is approved and checked in this action, not later.
        const deps = defaultConnectDeps();
        const saved = await saveConnectionToken(deps.file, action.name, action.token, defaultTokenStore(), { approve: (name, fingerprint) => deps.approve(deps.root, name, fingerprint), check: (spec) => deps.check(spec, deps.root) });
        return saved.ok ? { ok: true, text: `It can use: ${(saved.tools ?? []).join(', ')}.` } : { ok: false, error: saved.reason };
      }
      case 'agent.servers': {
        // Only servers already on the person's list, and turned on, can be named.
        const known = (await listConnections()).map((item) => item.name);
        const set = await setAgentServers(action.tic, action.servers, known);
        return set.ok ? { ok: true, text: 'Saved. Any agreement for this agent asks again.' } : { ok: false, error: set.reason };
      }
      case 'agent.example': {
        // Saved paused: starting an example turns nothing on and sends nothing.
        const started = await startExample(action.id);
        return started.ok ? { ok: true, text: `${started.name} is saved and paused. Try it, or change it in words.` } : { ok: false, error: started.reason };
      }
      case 'connection.signin': {
        // Opens nothing here: the page address comes back, and the person opens it in their own browser.
        const signed = await startSignIn(action.name);
        return signed.ok ? { ok: true, text: signed.text, url: signed.url } : { ok: false, error: signed.reason };
      }
      case 'connection.test': {
        const tested = await testConnection(action.name);
        return tested.ok ? { ok: true, text: `It can use: ${tested.tools.join(', ')}.` } : { ok: false, error: tested.reason };
      }
      case 'connection.remove': {
        await removeConnection(action.name).catch(() => undefined);
        return { ok: true };
      }
      case 'agent.restore': {
        const restored = await restoreAgentVersion(action.tic, action.version);
        return restored.ok ? { ok: true } : { ok: false, error: restored.reason };
      }
      case 'brief.preferences.clear': await clearBriefPreferences(action.tic, action.id); return { ok: true };
      case 'watch.remove': await removeWatch(action.tic, action.id); return { ok: true };
      case 'watch.pause': await pauseWatch(action.tic, action.id); return { ok: true };
      case 'watch.resume': await resumeWatch(action.tic, action.id); return { ok: true };
      case 'rule.pause': return (await pauseRule(action.id)) ? { ok: true } : { ok: false, error: 'That rule is gone.' };
      case 'rule.resume': return (await resumeRule(action.id)) ? { ok: true } : { ok: false, error: 'That rule is gone, or it was stopped.' };
      case 'rule.stop': return (await stopRule(action.id)) ? { ok: true } : { ok: false, error: 'That rule is gone.' };
      case 'tidy.putback': return putBackTidyUp(action.run);
      case 'skill.draft': {
        const made = await draftHowTo(action.tic, action.entry);
        return made.ok ? { ok: true, draft: made.draft } : { ok: false, error: made.error };
      }
      case 'skill.keep': await keepSkill(action.tic, action.draft, { name: action.name, when: action.when, steps: action.steps, private: action.private }); return { ok: true };
      case 'skill.edit': await editSkill(action.tic, action.id, { name: action.name, when: action.when, steps: action.steps }); return { ok: true };
      case 'skill.remove': await removeSkill(action.tic, action.id); return { ok: true };
      case 'record.start': return { ok: true, recording: await startRecording(action.tic, via, { browser: action.browser, tab: action.tab }) };
      case 'record.stop': return { ok: true, recording: await stopRecording(action.tic) };
      case 'record.cancel': await discardRecording(action.tic); return { ok: true, recording: null };
      case 'record.write': return { ok: true, recording: writeSteps(action.tic) };
      case 'record.draft': {
        const made = await draftRecordedHowTo(action.tic, action.lines);
        return { ok: true, draft: made.draft, ...(made.note ? { note: made.note } : {}) };
      }
    }
  } catch (error) {
    if (error instanceof RecordingError) return { ok: false, error: plainWords(error.message, 'The tab could not be watched. Try again.'), code: error.code, ...(error.tabs ? { tabs: error.tabs } : {}) };
    return { ok: false, error: plainWords(error instanceof Error ? error.message : undefined, 'That could not be done. Try again.') };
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

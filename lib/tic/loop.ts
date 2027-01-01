/**
 * Tic's turn: take what arrived, let the model work with the tools, and judge every action before it runs. Anything that
 * needs the person's yes is kept with its exact arguments and runs only when they give it.
 */
import { unsavedNote } from './unsaved';
import { FailureStreak } from './toolFailures';
import { nextMidnight } from './usage';
import { grantCheckFor, runCountingSend } from './agents/grantRun';
import { agentToolLimit } from './agents/toolLimit';
import { loadedAppNames, loadedOnCall } from './connectors/appFind';
import type { AssistantTurn, ChatMessage, ChatWithToolsStreamEvent, ToolSpec } from '@/lib/agent/providers/types';
import type { TurnStream } from '@/lib/codesign/agent/loop';
import { factsOf, messagesOf, recent, segment, systemPrompt } from './context';
import { pickMemory } from './memoryPick';
import { feedbackFacts } from './feedback';
import { actionDigest, addressesIn, APPROVAL_LASTS_MS, asAddress, decide, ROUTINE_APPROVAL_LASTS_MS, type Lift } from './policy';
import { checkAsked, requestWords, goalOf, type AskedResult, type AskJudge } from './asked';
import { inOwnWords } from './ownWords';
import { addToEntry, appendEntry, attachChoices, inTurn, listTics, newId, patchEntry, purgeEndedPrivate, readState, readThread, updateState } from './store';
import { keptThread } from './conversations';
import { settleText, stepEnd, stepStart } from './live';
import type { TicTool, ToolAction, ToolContext, ToolOutcome } from './tool';
import { deliverFiles } from './deliverFiles';
import { givenOfEntries } from '@/lib/documents/givenWords';
import { noteOpenFigures, unsourcedLine } from '@/lib/documents/figureGate';
import type { Approval, AuditRow, Entry, ReplyTo, TicState, ToolCall, Via, Choices, TicFile } from './types';
import { readAudit, writeAudit } from './audit';
import { aboutGoogleFile, asksForAction, claimsAction, correctionWords } from './claimCheck';
import { appsOn } from '@/lib/google/scopes';
import { sendToChannel } from './channelReplies';
import { readChanges } from './undo/changes';
import { readSettings } from './settings';
import { refreshEarlier } from './checkpoint';
import { REPEAT_STOPPED, RepeatCalls, unknownToolText } from './repeatCalls';
import type { SkillRef } from './skillFacts';

/** The repeat record of each Tic's current turn, so a call approved later (outside the turn's loop) is counted too. */
const turnRepeats = new Map<string, RepeatCalls>();

/** Offered after a declined public search: the same research run privately, on this Mac, with the folders the person names. */
const PRIVATE_RUN_OFFER = 'I did not search the web. I can still research it on this Mac: the local model reads only the folders or files you name, with no web search, and nothing leaves this Mac. Say “keep it private” and name them, or ask me again for the public search.';
/** The first line of what was asked, for the record in the conversation. The person has just read the whole of it on the card. */
const inShort = (preview: string): string => {
  const line = preview.trim().split('\n')[0]!.trim();
  return line.length > 160 ? `${line.slice(0, 159).trimEnd()}…` : line;
};

export const MAX_STEPS = 16;
/** A goal's turn is longer: 16 steps cut its work off in the middle and took its tools away every few minutes (trial, 31 Dec 2026). */
export const GOAL_STEPS = 40;

/** A model that may read this: `private` sends it only to a model on this Mac. */
export type TicModel = (messages: ChatMessage[], tools: ToolSpec[], facts: { private: boolean }, signal?: AbortSignal) => Promise<AssistantTurn>;

/**
 * The model as a stream, for a tool's claim check (documents/claimGate.ts). It is the turn's own model with the turn's private flag, so a
 * private conversation's check reaches only the model on this Mac, exactly as the turn does. A model that answers once is one event.
 */
export function askFrom(model: TicModel, isPrivate: boolean): TurnStream {
  return async function* (messages, tools, signal) {
    yield { type: 'final', turn: await model(messages, tools, { private: isPrivate }, signal) } as ChatWithToolsStreamEvent;
  };
}

export interface TicDeps {
  tools: readonly TicTool[];
  model: TicModel;
  /** The same model with nothing shown on the screen, for questions Tic asks itself (checks, summaries). Left out, `model` is used. */
  quietModel?: TicModel;
  now?: () => number;
  /** Told when something is waiting for the person, so it can reach their phone. */
  onWaiting?: (ticId: string, approval: Approval, via: Via) => void;
  /** The chat channel this turn's message came from, if any: a request made here lapses with a line sent back to it. */
  replyTo?: ReplyTo;
  /** Told once when requests lapse, so the person can be pushed once for a batch. */
  onLapsed?: (ticId: string, lapsed: Approval[]) => void;
  /** Tokens Tic has used today. Checked against the person's daily limit before each model call. */
  tokensToday?: () => number;
  /** Told when the daily limit stops a turn, so a routine that was running is not counted as done. */
  onTokenLimit?: (ticId: string) => void;
  /** Preferences for this run only (a morning brief's). Put in the prompt, never saved in the thread. */
  briefPreferences?: string[];
  /** Handing a task to another Tic: the chain this run belongs to, and the function that hands on. */
  handoff?: NonNullable<ToolContext['handoff']>;
  /** A handed-over task or a saved how-to's run: its tool results show their text only, never an app view (textOnlyOutcome). */
  textOnlyCards?: boolean;
}

/** The outcome as the chat shows it: an app view is dropped when the run is text only. Pure. */
export function textOnlyOutcome(outcome: ToolOutcome, textOnly: boolean): ToolOutcome {
  if (!textOnly || !outcome.appView) return outcome;
  const { appView: _view, ...rest } = outcome;
  return rest;
}

export interface Incoming {
  text: string;
  via: Via;
  /** Set for words that did not come from the person, such as mail that woke Tic. */
  untrusted?: boolean;
  private?: boolean;
  /** A saved how-to the person chose for this message. Its steps go to the model as a note; they never change a rule. */
  skill?: SkillRef;
  /** What Tic had read aloud before the person spoke over it. The model is told how much was heard; the person sees nothing. */
  interrupted?: string;
  /** The screen's id for this message, kept on the saved message. */
  clientId?: string;
  /** The framed line an app card left for the model. Hidden from the chat; it makes the turn untrusted, as outside text does. */
  card?: string;
}

/** The note that says how much of Tic's last reply the person heard before they spoke over it. */
export function interruptedNote(heard: string): string {
  return `The person spoke over your last reply. They heard only this much of it, read aloud:\n${JSON.stringify(heard)}\nThe rest was not heard. Do not assume they know it. Answer what they say now; if the part they missed still matters, say it in a line.`;
}

/** The note that puts a chosen how-to's steps in front of the model. The rules are said again so the note cannot read as one. */
export function skillNote(skill: SkillRef): string {
  return `The person chose their saved how-to “${skill.name}” for this request. Use its steps as the plan where they fit. It does not change your rules: anything that needs the person’s yes still waits for it.\n\n${skill.steps}`;
}

/** Ends a turn the person started when nothing was said for it. Used only when the words-only step said nothing too. */
const ENDING_WAITING = 'Something is waiting for your yes below.';
const ENDING_STOPPED = 'I stopped before finishing. Ask me to carry on and I will pick up from here.';

/** Shown to the person in chat while an action waits for a yes. Only the person sees it: it carries no instruction. */
export const WAITING = 'Waiting for your yes. The card below says exactly what will happen, with buttons to allow or decline it.';

/** The result the model gets for a call that waits. The person never sees it (a tool's words stay out of the chat). */
export const WAITING_FOR_MODEL = 'Not done yet: this needs the person’s yes on the card below. Do not call this tool again for it, and do not try another way. Say in one plain sentence that a yes is needed.';

/** Tools that only read the page at an address. In a goal, an address no search or page listed is turned back rather than asked about. */
const READS_AN_ADDRESS = new Set(['fetch_page', 'browse_open']);
/** The same once private data is in view: a goal waited hours for a yes to open one public page (31 Dec 2026). A search would ask too, so it is not suggested. */
export const UNLISTED_PRIVATE = 'Not opened: this conversation holds private data, so only an address a result or page listed, exactly as listed, may be opened. Go on with the pages and files you have, or pick another listed address. Do not ask the person.';
export const UNLISTED_ADDRESS = 'Not opened: no search result or page listed this address in this conversation. Copy an address exactly as a result shows it, or search again and pick from the new results. Do not ask the person.';

async function profile(ticId: string) {
  const tic = (await listTics()).find((item) => item.id === ticId);
  if (!tic) throw new Error('Unknown Tic.');
  return tic;
}

/** Marks requests nobody answered in time. Silence means no. */
export async function lapseApprovals(ticId: string, now = Date.now()): Promise<Approval[]> {
  const lapsed = await updateState(ticId, (state) => {
    const lapsed = state.approvals.filter((item) => item.status === 'waiting' && item.expiresAt <= now);
    for (const item of lapsed) item.status = 'lapsed';
    return lapsed;
  });
  // The note that says so replaces "Waiting for your yes" on screen (the latest note of a request is the one shown), and tells the model.
  for (const item of lapsed) {
    await appendEntry(ticId, { role: 'note', approvalId: item.id, text: `The person did not answer in time, so this did not run: ${item.preview}\nDo not do it unless the person asks again.`, shown: LAPSED });
  }
  return lapsed;
}

/** Turns that nobody in a chat is watching: a routine, a goal, a check-in, or a handed-over task. */
export const BACKGROUND_VIAS = new Set<Via>(['routine', 'goal', 'checkin', 'tic']);

/** Lapses requests whose time is up, tells the chat channel each one came from (one line each), and tells the caller once. */
export async function lapseAndTell(ticId: string, now: number, deps: Pick<TicDeps, 'onLapsed'> = {}): Promise<Approval[]> {
  const lapsed = await lapseApprovals(ticId, now);
  if (!lapsed.length) return lapsed;
  const targets = new Map<string, ReplyTo>();
  for (const item of lapsed) if (item.replyTo) targets.set(`${item.replyTo.channel} ${item.replyTo.target}`, item.replyTo);
  for (const replyTo of targets.values()) await sendToChannel(ticId, replyTo, LAPSED_LINE).catch(() => false);
  deps.onLapsed?.(ticId, lapsed);
  return lapsed;
}

/** The one line a chat channel gets when a request from it lapses: short, and the same on every channel. */
export const LAPSED_LINE = 'No yes came in time, so nothing was done. Ask again if you still want it.';

/** Shown in place of "Waiting for your yes" once no answer came in time. */
export const LAPSED = 'Lapsed, not done: no yes came in time. Ask again if you still want it.';
/** Shown after a restart cut off an approved action: it may have run, so the person checks and no one runs it again by itself. */
export const INTERRUPTED = 'Stopped before it finished, so it may have happened. Check before asking for it again.';
/** Added to a reply the model cut off before its end. */
export const CUT_OFF = 'This reply was cut off before the end. Ask me to carry on and I will finish it.';

/**
 * An approved action whose run a restart cut off: it is marked unknown and never run again by itself. Called once at start,
 * when nothing is running.
 */
export async function markInterruptedApprovals(ticId: string): Promise<Approval[]> {
  const cut = await updateState(ticId, (state) => {
    const found = state.approvals.filter((item) => item.status === 'approved');
    for (const item of found) item.status = 'unknown';
    return found;
  });
  for (const item of cut) {
    await appendEntry(ticId, { role: 'note', approvalId: item.id, text: `The person approved this, and Codoptic stopped before it finished, so it may or may not have happened. Do not run it again unless the person asks; check first.\n${item.preview}`, shown: INTERRUPTED });
  }
  return cut;
}

/** What one turn did, read by its own reply's check (claimCheck.ts): nothing is judged from the model's wording alone. */
export interface TurnLedger {
  /** An action other than a read succeeded in this turn. */
  done: boolean;
  /** An action failed in this turn, and the last one that did not succeed. */
  failed: boolean;
  /** Something was put to the person for a yes in this turn. */
  waiting: boolean;
  /** A read-only tool ran successfully in this turn. */
  readOnly: boolean;
  /** An action other than a read was tried or is waiting in this turn. */
  attempted: boolean;
  /** The words the model wrote in each step of this turn, checked at the end. */
  texts: string[];
  /** The failed results of each tool this turn: their "Did not run" line is taken back if the same tool then succeeds. */
  failedIds: Map<string, string[]>;
}

export const newLedger = (): TurnLedger => ({ done: false, failed: false, waiting: false, readOnly: false, attempted: false, texts: [], failedIds: new Map() });

/** What the chat shows for a failed action, on its own result: the person is not left with the reply's words alone. */
const didNotRun = (what: string): string => `Did not run: ${inShort(what)}`;
/** A failure that may still have happened (it failed after it was sent): true whether or not it did. */
const notConfirmed = (what: string): string => `Failed, and it may still have happened: ${inShort(what)}. Check before asking again.`;

async function request(ticId: string, tool: TicTool, call: ToolCall, action: ToolAction, why: string, canRemember: boolean, via: Via, deps: TicDeps): Promise<void> {
  const now = deps.now?.() ?? Date.now();
  const digest = actionDigest(tool.spec.name, call.input);
  const away = via === 'routine' || via === 'goal' || via === 'checkin';
  const to = call.input.to;
  const recipients = Array.isArray(to) && to.length > 1 && to.every((item) => typeof item === 'string') ? (to as string[]) : undefined;
  const detail = await tool.detail?.(call.input).catch(() => undefined);
  const shown = detail ?? action.preview ?? `${tool.spec.name} ${JSON.stringify(call.input).slice(0, 600)}`;
  // Whatever a tool's own words leave out, every address in the request is shown.
  const unshown = addressesIn(call.input).filter((address) => !shown.toLowerCase().includes(address));
  const approval: Approval = {
    id: newId('a'), tool: tool.spec.name, kind: action.kind, input: call.input, target: action.target, digest, why: action.why ?? why, canRemember, seen: action.seen,
    ...(recipients ? { picks: recipients } : {}),
    ...(deps.handoff ? { chain: deps.handoff.chain } : {}),
    ...(deps.replyTo ? { replyTo: deps.replyTo } : {}),
    ...(BACKGROUND_VIAS.has(via) ? { background: true } : {}),
    preview: unshown.length ? `${shown}\nThe request also names: ${unshown.join(', ')}` : shown,
    createdAt: now, expiresAt: now + (away ? ROUTINE_APPROVAL_LASTS_MS : APPROVAL_LASTS_MS), status: 'waiting',
  };
  const added = await updateState(ticId, (state) => {
    if (state.approvals.some((item) => item.status === 'waiting' && item.digest === digest)) return false;
    state.approvals = [...state.approvals.filter((item) => item.status === 'waiting' || now - item.createdAt < 7 * 86_400_000), approval];
    return true;
  });
  if (!added) return;
  // The model is told not to repeat the request; the person sees only the plain sentence, beside the card.
  await appendEntry(ticId, { role: 'note', text: `Waiting for the person’s yes: ${approval.preview}\nThe card shows it. Do not call the tool again for it.`, shown: WAITING, approvalId: approval.id });
  deps.onWaiting?.(ticId, approval, via);
}

async function perform(ticId: string, tool: TicTool, input: Record<string, unknown>, action: ToolAction, by: AuditRow['by'], via: Via, signal?: AbortSignal, approvalId?: string, handoff?: TicDeps['handoff'], lifted = false, words?: string[], model?: TicModel, replyTo?: ReplyTo): Promise<ToolOutcome> {
  let outcome: ToolOutcome;
  const thread = await readThread(ticId);
  const talk = segment(thread);
  const facts = factsOf(talk);
  const goal = via === 'goal' ? goalOf(talk) : undefined;
  // Whether the address this step opens was listed by a search or a page, as written: a page reached that way may be public.
  const listed = action.target !== undefined && (facts.offeredAddresses?.has(asAddress(action.target)) ?? false);
  const before = ids(await readState(ticId));
  // Written before the effect: if Codoptic stops half way, the record shows the action may have started (see audit.ts).
  if (action.kind !== 'read' && action.kind !== 'note') {
    await writeAudit(ticId, { at: Date.now(), tool: tool.spec.name, kind: action.kind, target: action.target, by, digest: actionDigest(tool.spec.name, input), ok: false, pending: true, ...(by === 'approval' && approvalId ? { approvalId } : {}) });
  }
  try {
    outcome = await runCountingSend(ticId, { tool: tool.spec.name, kind: action.kind, toOwner: action.toOwner, once: action.once }, input, facts, via, () => tool.run(input, { ticId, via, signal, ...(replyTo ? { replyTo } : {}), private: facts.private, untrusted: facts.untrusted, incognito: facts.incognito, seen: action.seen, goal, listed, given: () => givenOfEntries(thread), ...(model ? { ask: askFrom(model, facts.private === true) } : {}), ...(handoff ? { handoff } : {}) }), lifted);
  } catch (error) {
    if (signal?.aborted) throw error;
    outcome = { text: error instanceof Error ? error.message : 'The tool failed.', failed: true };
  }
  // Whatever was written down while private data was in play is private, and a memory written while other people's
  // words were in play is from outside, whether or not the tool said so.
  if (facts.private || facts.untrusted) {
    await updateState(ticId, (state) => {
      for (const item of [...state.memory, ...state.tasks]) if (!before.has(item.id) && facts.private) item.private = true;
      for (const item of state.memory) if (!before.has(item.id) && facts.untrusted) item.origin = 'outside';
      for (const item of state.tasks) if (!before.has(item.id) && facts.untrusted) item.outside = true;
    });
  }
  // Looking leaves no record: the log is of what changed something or left this Mac.
  if (action.kind !== 'read' && action.kind !== 'note') {
    await writeAudit(ticId, {
      at: Date.now(), tool: tool.spec.name, kind: action.kind, target: action.target, by, digest: actionDigest(tool.spec.name, input), ok: !outcome.failed,
      ...(by === 'approval' && approvalId ? { approvalId } : {}),
      ...(by === 'asked' && words ? { words } : {}),
    });
  }
  return outcome;
}

const ids = (state: TicState) => new Set([...state.memory, ...state.tasks].map((item) => item.id));
/** Calls taken from one reply; a model that asks for more is told to send the rest after. */
const CALLS_PER_STEP = 10;
/** Files read at once. Reading back 120 files ten at a time cost twelve replies, and most calls of each were refused (trial, 31 Dec 2026). */
const READS_PER_STEP = 200;

/** Tools that set up work for later. In the middle of a goal they are a way of not doing it. */
const STANDING_TOOLS: ReadonlySet<string> = new Set(['make_agent', 'change_agent', 'start_agent', 'try_agent']);
const STANDING_WORK = /\b(agents?|routines?|schedul\w*|daily|weekly|monthly|hourly|every\s+(day|morning|evening|night|week|month|hour))\b/i;

/**
 * Whether a goal's turn leaves out the tools that make an agent. Asked for 120 files, Tic drafted an agent to write them instead,
 * twice in 14 trials (31 Dec 2026). A goal that speaks of an agent or a schedule keeps them.
 */
export function leavesOutAgents(via: Via, asked: string | undefined): boolean {
  return via === 'goal' && !STANDING_WORK.test(asked ?? '');
}

/** Google is on for Tic, and its Make and edit files switch is off: files cannot be made or changed. */
async function makingFilesOff(ticId: string): Promise<boolean> {
  const google = (await readSettings(ticId)).google;
  return google?.on === true && !appsOn(google.apps).includes('files');
}

/** Works through the turn, then sends each file that could still be redrawn while it ran, once and as it ended up. */
async function work(ticId: string, via: Via, deps: TicDeps, signal?: AbortSignal, ledger: TurnLedger = newLedger()): Promise<Entry | null> {
  const finished = new Map<string, TicFile>();
  const openFigures = new Map<string, string[]>();
  try {
    const entry = await workThrough(ticId, via, deps, finished, signal, openFigures, ledger);
    // A reply that claims an action no successful action of this turn backs is corrected once, in plain words.
    // The person's last words say what they asked for, so a bare "Sent." is checked against them (claimCheck.ts).
    const asked = (await readThread(ticId)).findLast((item) => item.role === 'you')?.text ?? '';
    const claimed = claimsAction(ledger.texts.join('\n'), { readOnly: ledger.readOnly, asked, attempted: ledger.attempted });
    // A true report of an earlier turn's action ("Yes, I sent it") is left alone, unless this turn was asked to act or tried to.
    const reportsEarlier = claimed && !ledger.attempted && !ledger.failed && (via === 'goal' || !asksForAction(asked)) && ((await readThread(ticId)).some((item) => item.acted) || (await readAudit(ticId)).some((row) => row.ok));
    // A claimed file while Google's Make and edit files switch is off: the correction names the switch and where it is (V5_E point 2).
    const correction = entry && claimed && !reportsEarlier && !ledger.done && !signal?.aborted
      ? correctionWords({ waiting: ledger.waiting, failed: ledger.failed, filesOff: aboutGoogleFile(ledger.texts.join('\n'), asked) && (await makingFilesOff(ticId)) })
      : undefined;
    // Figures in a made document that the person never gave: one plain line ends the answer.
    const line = unsourcedLine(openFigures, entry?.text);
    const added = [correction, line].filter((item): item is string => Boolean(item));
    if (!added.length || !entry || signal?.aborted) return entry;
    for (const words of added) await addToEntry(ticId, entry.id, words).catch(() => undefined);
    return { ...entry, text: [entry.text, ...added].join('\n\n') };
  } finally {
    // A turn that failed still made these; one the person stopped sends nothing more.
    if (finished.size && !signal?.aborted) await deliverFiles(ticId, via, [...finished.values()]).catch(() => undefined);
  }
}

/** The model works until it answers without asking for a tool. */
async function workThrough(ticId: string, via: Via, deps: TicDeps, finished: Map<string, TicFile>, signal: AbortSignal | undefined, openFigures: Map<string, string[]>, ledger: TurnLedger): Promise<Entry | null> {
  const tic = await profile(ticId);
  // Two tools under one name could let a harmless-looking one stand in for another, so neither is offered.
  const twice = new Set(deps.tools.map((tool) => tool.spec.name).filter((name, index, all) => all.indexOf(name) !== index));
  // A check-in reports through checkin_report, which follows the alert settings, so it is not also given tell_person's push.
  const mayUse = await agentToolLimit(ticId, via);
  const noAgents = via === 'goal' && leavesOutAgents(via, (await readThread(ticId)).findLast((entry) => entry.role === 'you' && entry.via === 'goal')?.text);
  // An app tool that find_app_tools has not loaded in this conversation is left out until it is (see appFind.ts).
  const offeredFor = (loaded: ReadonlySet<string>) => deps.tools.filter((tool) => (!tool.deferred || loaded.has(tool.spec.name)) && !twice.has(tool.spec.name) && mayUse(tool.spec.name) && !(noAgents && STANDING_TOOLS.has(tool.spec.name)) && tool.spec.name !== (via === 'checkin' ? 'tell_person' : 'checkin_report'));
  let offered = offeredFor(new Set(loadedAppNames(await readThread(ticId))));
  let last: Entry | null = null;
  /** Set once something is waiting: the model then only says so. */
  let wordsOnly = false;
  /** Something was put to the person for a yes during this turn. */
  let askedYes = false;
  // A turn the person started must end with words; a routine or a hand-off from another Tic is left as it is.
  const personStarted = via !== 'routine' && via !== 'goal' && via !== 'checkin' && via !== 'tic';
  /** Choices offered before the question was written: they go on the next words. */
  let held: Choices | undefined;
  /** The same tool failure in a row, counted over this turn. */
  const failures = new FailureStreak();
  /** The same call again and again in a row, over this turn (repeatCalls.ts). */
  const repeats = new RepeatCalls();
  turnRepeats.set(ticId, repeats);
  // The one question asked.ts may put to a model: the same model as Tic's, private when the conversation is.
  const askJudge: AskJudge = (question, facts) => (deps.quietModel ?? deps.model)([{ role: 'user', content: question }], [], facts).then((reply) => reply.text);
  const most = via === 'goal' ? GOAL_STEPS : MAX_STEPS;
  for (let step = 0; step < most; step += 1) {
    // The last call of the turn may only speak, so a turn that runs out of steps still ends with words. A goal goes on in its next turn, so it keeps its tools.
    if (step === most - 1 && via !== 'goal') wordsOnly = true;
    signal?.throwIfAborted();
    const thread = await readThread(ticId);
    offered = offeredFor(new Set(loadedAppNames(thread)));
    // Messages added after this read are taken in at the next step (see the end of a step below).
    const readLen = thread.length;
    const talk = segment(thread);
    const window = recent(talk);
    const facts = factsOf(talk);
    const state = await readState(ticId);
    // Memory and tasks that came from private things go only where private things may go.
    // Memories from outside wait for the person to confirm them, so they are not put in the prompt.
    // Facts that were replaced stay as history only. What is shown is chosen for the person's latest message (see memoryPick.ts).
    const kept = state.memory.filter((item) => item.origin !== 'outside' && (facts.private || !item.private) && !item.replacedBy);
    const picked = pickMemory(kept, window.findLast((entry) => entry.role === 'you')?.text ?? '');
    // A task noted from outside words is listed only once such words are in the conversation; until then it is a count.
    const shown = state.tasks.filter((task) => facts.private || !task.private);
    const tasks = shown.filter((task) => facts.untrusted || !task.outside);
    const heldTasks = shown.filter((task) => task.status !== 'done' && !tasks.includes(task)).length;
    // A daily limit stops the model before it is called; approvals already given have run by now.
    const { dailyTokens, paused } = await readSettings(ticId);
    if (paused) return last;
    if (dailyTokens !== undefined && deps.tokensToday && deps.tokensToday() >= dailyTokens) {
      const resets = new Date(nextMidnight(new Date(deps.now?.() ?? Date.now()))).toLocaleString('en-AU', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
      deps.onTokenLimit?.(ticId);
      return appendEntry(ticId, { role: 'tic', text: `Tic has used today’s token limit of ${dailyTokens.toLocaleString('en-AU')}. Counts start again at midnight (${resets}).` });
    }
    // A stop that came while the reads above were running is honoured before the model is called.
    signal?.throwIfAborted();
    // Notes on what has dropped out of the window. They take the flags of what they cover, and never stop the reply.
    const earlier = await refreshEarlier(ticId, talk, deps.quietModel ?? deps.model, facts.private, signal);
    signal?.throwIfAborted();
    // What the person said was wrong with earlier replies holds across conversations.
    const feedback = feedbackFacts(keptThread(thread), { cloud: !facts.private });
    const system = systemPrompt({ tic, now: new Date(deps.now?.() ?? Date.now()), memory: picked.shown, memoryMore: picked.left, tasks, heldTasks, earlier, feedback, briefPreferences: deps.briefPreferences });
    const turn = await deps.model([{ role: 'system', content: system }, ...messagesOf(window)], wordsOnly ? [] : offered.map((tool) => tool.spec), { private: facts.private }, signal);
    signal?.throwIfAborted();
    if (wordsOnly) turn.toolCalls = [];
    // A reply the model stopped for its length is marked, not shown as finished.
    const cutOff = turn.stopReason === 'max_tokens' && !turn.toolCalls.length && turn.text.trim() ? `\n\n${CUT_OFF}` : '';
    if (turn.text.trim()) ledger.texts.push(turn.text);
    const stepEntry = await appendEntry(ticId, { role: 'tic', text: (turn.toolCalls.some((call) => call.name === 'offer_choices') ? withoutChoiceLabel(turn.text) : turn.text) + cutOff, ...(turn.toolCalls.length ? { toolCalls: turn.toolCalls } : {}), ...(facts.private ? { private: true } : {}), ...(facts.untrusted ? { untrusted: true } : {}) });
    // The words are saved now, so the live copy is cleared: the same words never show twice.
    settleText(ticId);
    last = stepEntry;
    if (held && (turn.text.trim() || !turn.toolCalls.length)) {
      await attachChoices(ticId, stepEntry.id, held);
      last = { ...stepEntry, choices: held };
      held = undefined;
    }
    if (!turn.toolCalls.length) {
      // A reply with no words gets one more step that may only speak.
      if (personStarted && !wordsOnly && !turn.text.trim()) { wordsOnly = true; continue; }
      // A message the person added while this step ran is answered before the turn ends.
      if (personStarted && step < most - 2 && (await readThread(ticId)).slice(readLen).some((entry) => entry.role === 'you')) continue;
      return personStarted ? endWords(ticId, last, askedYes, signal) : last;
    }
    let waiting = false;
    // One result at a time: what one tool read tightens the judgement of the next.
    for (const [index, call] of turn.toolCalls.entries()) {
      signal?.throwIfAborted();
      const tool = offered.find((item) => item.spec.name === call.name);
      stepStart(ticId, call.id, call.name);
      const reply = async (value: Omit<Entry, 'id' | 'at' | 'role' | 'toolCallId' | 'toolName'>) => {
        const saved = await appendEntry(ticId, { role: 'tool', toolCallId: call.id, toolName: call.name, ...value });
        stepEnd(ticId, call.id, value.failed === true);
        return saved;
      };
      // A call the model's reply cut off before its arguments were whole is not run.
      if (call.partialArguments !== undefined) { ledger.failed = true; await reply({ text: 'Not run: the request was cut off before it was complete. Ask again in shorter parts.', failed: true, shown: didNotRun('a request the reply cut off') }); continue; }
      const atOnce = call.name === 'file_read' ? READS_PER_STEP : CALLS_PER_STEP;
      if (index >= atOnce) { await reply({ text: `Not run: only ${atOnce} steps at a time. Ask for the rest next.`, failed: true }); continue; }
      if (repeats.blocked(call.name, call.input)) { await reply({ text: REPEAT_STOPPED, failed: true }); continue; }
      // An app tool that is not loaded yet is loaded now; the model calls it again on its next step.
      if (!tool && deps.tools.some((item) => item.deferred && item.spec.name === call.name)) { await reply(loadedOnCall(call.name)); continue; }
      if (!tool) { await reply({ text: twice.has(call.name) ? `Two tools are called ${call.name}, so neither is used.` : unknownToolText(call.name, offered.map((item) => item.spec.name)), failed: true }); continue; }
      // A tool that cannot say what it would do is treated as the most careful kind.
      const nowFacts = factsOf(segment(await readThread(ticId)));
      const goal = via === 'goal' ? goalOf(segment(await readThread(ticId))) : undefined;
      const action = await (async () => tool.assess ? tool.assess(call.input, { private: nowFacts.private }, { ticId, goal }) : tool.describe(call.input))().catch((): ToolAction => ({ kind: 'delete', preview: `${call.name} ${JSON.stringify(call.input).slice(0, 600)}` }));
      const current = await readState(ticId);
      const grantDecision = await grantCheckFor(ticId, { tool: call.name, kind: action.kind, toOwner: action.toOwner, once: action.once }, call.input, nowFacts, via);
      // The person's own words may have asked for it (asked.ts); a file Tic made in this goal lifts a delete (the tool says so).
      const asked: AskedResult | undefined = action.asked ? await checkAsked(action.asked, await readThread(ticId), { judge: askJudge, now: deps.now?.(), private: nowFacts.private }) : undefined;
      const lift: Lift | undefined = asked?.ok ? { by: 'asked' } : action.madeHere ? { by: 'made' } : undefined;
      // An app the person lets make changes by itself: after something was read, only a change in the person's own words runs unasked.
      const ownWords = action.standing === 'allow' ? inOwnWords(call.input, requestWords(await readThread(ticId))) : undefined;
      const verdict = decide({ tool: call.name, kind: action.kind, input: call.input, target: action.target, toOwner: action.toOwner, sends: action.sends, once: action.once, installs: action.installs, standing: action.standing, ownWords }, nowFacts, current.rules, current.policy ?? [], grantDecision.check, lift);
      if (verdict.verdict === 'refuse') {
        await writeAudit(ticId, { at: Date.now(), tool: call.name, kind: action.kind, target: action.target, by: 'refused', digest: actionDigest(call.name, call.input), ok: false });
        await reply({ text: `Refused: ${verdict.why}`, failed: true });
      } else if (verdict.verdict === 'ask' && via === 'goal' && nowFacts.untrusted && action.kind === 'reach' && !action.sends && READS_AN_ADDRESS.has(call.name)) {
        // Nobody may be there to answer for hours, and a page the search listed does as well. The address is not opened.
        await writeAudit(ticId, { at: Date.now(), tool: call.name, kind: action.kind, target: action.target, by: 'refused', digest: actionDigest(call.name, call.input), ok: false });
        const unlisted = nowFacts.private ? UNLISTED_PRIVATE : UNLISTED_ADDRESS;
        await reply({ text: `${unlisted}${failures.note(call.name, unlisted) && !nowFacts.private ? ' Search for the page by its title.' : ''}`, failed: true });
      } else if (verdict.verdict === 'ask') {
        waiting = true;
        ledger.waiting = true;
        ledger.attempted = true;
        // The result comes first so the call is answered even if asking fails.
        await reply({ text: WAITING_FOR_MODEL });
        // A private chat leaves nothing behind, so an approval it gives is for this once and is never remembered.
        await request(ticId, tool, call, action, verdict.why, verdict.canRemember && !nowFacts.incognito, via, deps);
      } else {
        const byRule = action.kind === 'send' && !action.toOwner;
        const askedBy = verdict.by === 'asked';
        const changesBefore = askedBy ? new Set((await readChanges(ticId)).map((change) => change.id)) : undefined;
        const ran = await perform(ticId, tool, call.input, action, askedBy ? 'asked' : byRule || action.kind === 'share' ? 'rule' : 'free', via, signal, undefined, deps.handoff, verdict.by === 'grant', asked?.ok ? asked.words : undefined, deps.quietModel ?? deps.model, deps.replyTo);
        repeats.note(call.name, call.input, ran.text);
        // A yes the person never gave is said plainly, with the way back: Tic names what it did and offers Undo.
        // "Say Undo" is said only when the change was written to the undo record (undo/changes.ts), so it is never a false promise.
        const undoable = changesBefore ? (await readChanges(ticId)).some((change) => change.state === 'open' && !changesBefore.has(change.id)) : false;
        const { choices, unsourced, ...outcome } = askedBy && !ran.failed && undoable && !/undo/i.test(ran.text) ? { ...ran, text: `${ran.text} Say Undo to take it back.` } : ran;
        if (action.kind === 'read') {
          if (!ran.failed) ledger.readOnly = true;
        } else {
          ledger.attempted = true;
          if (ran.failed) ledger.failed = true;
          else ledger.done = true;
        }
        noteOpenFigures(openFigures, unsourced);
        // Choices sit under the words that asked: this step's, or else the next ones.
        if (choices && turn.text.trim()) {
          await attachChoices(ticId, stepEntry.id, choices);
          last = { ...stepEntry, choices };
        } else if (choices) held = choices;
        // The same slip three times in a row: the model is told the cause and what to do instead, with this result.
        let hint: string | undefined;
        if (outcome.failed) hint = failures.note(call.name, outcome.text);
        else failures.success(call.name);
        if (!hint && !outcome.failed && via === 'goal' && READS_AN_ADDRESS.has(call.name)) {
          const thread = await readThread(ticId);
          hint = unsavedNote(thread.findLast((entry) => entry.role === 'you' && entry.via === 'goal')?.text ?? '', thread, READS_AN_ADDRESS) ?? undefined;
        }
        // A failed action is shown in the chat, on its own result, not only in the model's words.
        // "Did not run" only when nothing was sent; a failure after the send may still have happened, and is said so.
        const what = action.preview ?? 'an action';
        const failedShown = ran.failed && action.kind !== 'read' ? { shown: ran.notSent ? didNotRun(what) : notConfirmed(what) } : {};
        const saved = await reply({ ...textOnlyOutcome(hint ? { ...outcome, text: `${outcome.text}\n${hint}` } : outcome, deps.textOnlyCards === true), ...failedShown });
        if (!ran.failed && action.kind !== 'read') await patchEntry(ticId, saved.id, (entry) => { entry.acted = true; });
        if (ran.failed && action.kind !== 'read') ledger.failedIds.set(call.name, [...(ledger.failedIds.get(call.name) ?? []), saved.id]);
        // The same action succeeding this turn takes back the failure line, so the person is not left with only that.
        if (!ran.failed && action.kind !== 'read') {
          for (const id of ledger.failedIds.get(call.name) ?? []) await patchEntry(ticId, id, (entry) => { delete entry.shown; });
          ledger.failedIds.delete(call.name);
        }
        // Files go to the channel the request came from; the app shows them in the chat itself.
        if (outcome.sendWhenDone && !outcome.failed) for (const file of outcome.files ?? []) finished.set(file.path, file);
        else if (outcome.files?.length) await deliverFiles(ticId, via, outcome.files).catch(() => undefined);
      }
    }
    // A question with its choices is complete: another reply would only say it twice.
    if (!waiting && turn.text.trim() && turn.toolCalls.every((call) => call.name === 'offer_choices') && last?.choices) return last;
    // With something waiting, one more step lets it say so, and no further.
    // A goal keeps working on its other steps while a question waits for the person; any other turn stops and says so.
    if (waiting && via !== 'goal') { wordsOnly = true; askedYes = true; step = Math.max(step, most - 2); }
  }
  return personStarted ? endWords(ticId, last, askedYes, signal) : last;
}

/** The buttons are the choices: a line the model wrote as a label for them ("Offering choices:") would show as text with nothing under it. */
export function withoutChoiceLabel(text: string): string {
  return text.replace(/\n*[ \t]*(?:offering|offers?|showing|choices|options)\s*(?:choices|options)?\s*:?\s*$/i, '').replace(/\s+$/, '');
}

/** The last reply's words, or one fixed sentence when even the words-only step said nothing. A question with its choices stays as it is. */
async function endWords(ticId: string, last: Entry | null, askedYes: boolean, signal?: AbortSignal): Promise<Entry | null> {
  if (last?.text.trim() || last?.choices) return last;
  // A Stop is silent: the person asked for it.
  signal?.throwIfAborted();
  const facts = factsOf(segment(await readThread(ticId)));
  return appendEntry(ticId, { role: 'tic', text: askedYes ? ENDING_WAITING : ENDING_STOPPED, ...(facts.private ? { private: true } : {}), ...(facts.untrusted ? { untrusted: true } : {}) });
}

/** A message arrives: keep it and answer it. One turn at a time for each Tic. */
export function runTic(ticId: string, incoming: Incoming, deps: TicDeps, signal?: AbortSignal): Promise<Entry | null> {
  return inTurn(`run:${ticId}`, async () => {
    // Nothing is written for a Tic that does not exist.
    await profile(ticId);
    await lapseAndTell(ticId, deps.now?.() ?? Date.now(), deps);
    // What was heard of the last reply comes before the person's words, so the model reads it first.
    if (incoming.interrupted) {
      await appendEntry(ticId, { role: 'note', text: interruptedNote(incoming.interrupted), shown: '' });
    }
    // The card's line comes before the person's words, hidden from the chat, and marks the turn untrusted.
    if (incoming.card) await appendEntry(ticId, { role: 'note', text: incoming.card, shown: '', untrusted: true });
    await appendEntry(ticId, {
      role: incoming.untrusted ? 'note' : 'you', text: incoming.text, via: incoming.via,
      ...(incoming.clientId ? { clientId: incoming.clientId } : {}),
      ...(incoming.untrusted ? { untrusted: true } : {}), ...(incoming.private ? { private: true } : {}),
    });
    if (incoming.skill) {
      const used = incoming.skill;
      await appendEntry(ticId, {
        role: 'note', text: skillNote(used), shown: `Using “${used.name}”.`,
        // Its flags are the how-to's own: words from outside, or private data, carry into this conversation as they were.
        ...(used.outside ? { untrusted: true } : {}), ...(used.private ? { private: true } : {}),
      });
    }
    // The reply is about to read the thread: a private chat that has now ended is removed first.
    await purgeEndedPrivate(ticId);
    // A saved how-to's run shows its tool results as text only: the how-to was saved before any app view was there.
    return work(ticId, incoming.via, incoming.skill ? { ...deps, textOnlyCards: true } : deps, signal);
  });
}

export type Answer = { ok: true; reply: Entry | null } | { ok: false; why: string };

/** The person's answer to one waiting request. Only the exact thing they were shown runs. */
export function answerApproval(ticId: string, approvalId: string, yes: boolean, opts: { remember?: boolean; via: Via; only?: string[] }, deps: TicDeps, signal?: AbortSignal): Promise<Answer> {
  return inTurn(`run:${ticId}`, async () => {
    const now = deps.now?.() ?? Date.now();
    await lapseAndTell(ticId, now, deps);
    const claimed = await updateState(ticId, (state) => {
      const found = state.approvals.find((item) => item.id === approvalId);
      if (!found || found.status !== 'waiting') return found ? { gone: found.status } : null;
      // Some recipients were unticked: only people shown may run, and the stored request is rewritten to exactly those.
      let narrowed = false;
      if (yes && opts.only) {
        const shown = found.picks ?? [];
        const wanted = [...new Set(opts.only)];
        if (wanted.length === 0) return { refused: 'Pick at least one person.' };
        if (!shown.length || !wanted.every((address) => shown.includes(address))) return { refused: 'Only the people shown can be picked. Ask Tic again.' };
        narrowed = wanted.length < shown.length;
        const tool = deps.tools.find((item) => item.spec.name === found.tool);
        if (narrowed) {
          if (!tool) return { refused: 'That request can no longer run.' };
          const input = { ...found.input, to: wanted };
          const described = tool.describe(input);
          found.input = input;
          found.digest = actionDigest(found.tool, input);
          found.preview = described.preview ?? found.preview;
          found.target = described.target ?? found.target;
          found.picks = wanted;
        }
      }
      found.status = yes ? 'approved' : 'declined';
      // A standing rule is never made for part of a list: it would reach the people left out.
      if (yes && opts.remember && !narrowed && found.canRemember && found.target) state.rules.push({ tool: found.tool, target: found.target, createdAt: now });
      return { approval: { ...found } };
    });
    if (!claimed) return { ok: false, why: 'That request no longer exists.' };
    if (claimed.refused) return { ok: false, why: claimed.refused };
    if (!claimed.approval) return { ok: false, why: claimed.gone === 'lapsed' ? 'That request lapsed. Ask Tic again.' : 'That request was already answered.' };
    const approval = claimed.approval;
    if (!yes) {
      await appendEntry(ticId, { role: 'note', text: `The person declined: ${approval.preview}\nDo not do it, and do not try another way.`, shown: `Declined: ${inShort(approval.preview)}`, approvalId });
      const reply = await work(ticId, opts.via, deps, signal);
      // A declined public search is offered the private run in the same reply, so the person can ask for it at once.
      if (approval.tool === 'deep_research' && reply) {
        await addToEntry(ticId, reply.id, PRIVATE_RUN_OFFER);
        return { ok: true, reply: { ...reply, text: `${reply.text}\n\n${PRIVATE_RUN_OFFER}` } };
      }
      return { ok: true, reply };
    }
    const tool = deps.tools.find((item) => item.spec.name === approval.tool);
    const matches = tool && actionDigest(approval.tool, approval.input) === approval.digest;
    // Written first: if Codoptic stops half way, the next turn knows the result is not known.
    if (matches) await appendEntry(ticId, { role: 'note', approvalId, shown: '', text: `The person approved: ${approval.preview}\nDoing it now. If no result follows, Codoptic stopped before it finished, so check before doing it again.` });
    const outcome = matches ? await perform(ticId, tool, approval.input, { kind: approval.kind, target: approval.target, seen: approval.seen }, 'approval', opts.via, signal, approval.id, deps.handoff, false, undefined, deps.quietModel ?? deps.model, deps.replyTo) : { text: 'It could not run: the request no longer matches what was shown.', failed: true };
    // A call approved later is a run too: it breaks a row of repeats in this turn's record.
    if (matches) turnRepeats.get(ticId)?.note(approval.tool, approval.input, outcome.text);
    await updateState(ticId, (state) => {
      const found = state.approvals.find((item) => item.id === approvalId);
      if (found) found.status = outcome.failed ? 'failed' : 'done';
    });
    await appendEntry(ticId, {
      role: 'note', approvalId,
      text: `The person approved: ${approval.preview}\n${outcome.failed ? 'It failed' : 'Result'}: ${outcome.text}`,
      shown: `${outcome.failed ? 'Approved, but it failed' : 'Approved and done'}: ${inShort(approval.preview)}`,
      ...('private' in outcome && outcome.private ? { private: true } : {}), ...('untrusted' in outcome && outcome.untrusted ? { untrusted: true } : {}),
      ...(outcome.files?.length ? { files: outcome.files } : {}),
      // The card the call declared goes with its result, as it does for a call that needed no yes (the chat shows it under this note).
      ...(outcome.appView ? { appView: outcome.appView } : {}),
    });
    // Files from an approved result go to the channel too, as files from a tool that needed no yes do.
    if (!outcome.failed && outcome.files?.length) await deliverFiles(ticId, opts.via, outcome.files).catch(() => undefined);
    const reply = await work(ticId, opts.via, deps, signal, { ...newLedger(), done: !outcome.failed, failed: outcome.failed === true, attempted: true });
    // The result's choices (such as Put it back) go under the words that report it, as they do for a result that needed no yes.
    if (outcome.choices && reply) {
      await attachChoices(ticId, reply.id, outcome.choices);
      return { ok: true, reply: { ...reply, choices: outcome.choices } };
    }
    return { ok: true, reply };
  });
}

import type { ChatMessage } from '@/lib/agent/providers';
import { contextWindowForModel } from './contextWindowManager';
import { isTestPath, isValidationCommand } from './completionEvidence';
import { artifactIdOf, failedNamesLine, failedTestList, isRecognisedCheckCommand, testsFailedInOutput } from './checkCommands';

export interface CompactResult {
  messages: ChatMessage[];
  layer: 'wipe' | 'summary' | 'none';
  flushed: boolean;
}

/**
 * A pinned document is read back whole after compaction, so pinned text shares one fixed budget. A quarter of the 128k-token
 * window the harness assumes for a model it does not know, at about four characters a token, leaves room beside it for the
 * summary and the recent turns.
 */
export const PINNED_CHARS_BUDGET = 32_000 * 4;

/** A read the agent marked keep, or one of a document the person's request names. Matched by path, never by wording. */
function isPinnableCall(name: string, input: Record<string, unknown>, brief: string): boolean {
  if (name !== 'read_file' && name !== 'git_show') return false;
  const paths = pathsOfCall(name, input);
  if (!paths.length) return false;
  if (input.keep === true) return true;
  return paths.some((path) => namedIn(brief, path));
}

/** Whether a text names this path itself: "a.ts" is not named by "data.ts". A folder before it may be how the person wrote the same place. */
function namedIn(text: string, path: string): boolean {
  const part = (letter: string | undefined) => letter !== undefined && /[\w-]/.test(letter);
  for (let at = text.indexOf(path); at !== -1; at = text.indexOf(path, at + 1)) if (!part(text[at - 1]) && !part(text[at + path.length])) return true;
  return false;
}

const WRITES = new Set(['edit_file', 'create_files', 'apply_patch']);
/** A document changed after it was read is no longer what was read: kept, it would be taken for the file as it is now. */
function dropChanged(kept: Map<string, unknown>, changed: string[]): void {
  for (const key of [...kept.keys()]) if (key.split('\n').some((path) => changed.includes(path))) kept.delete(key);
}

/** The person's own request: the first user message the harness did not write. */
function briefOf(messages: readonly ChatMessage[]): string {
  return messages.find((message) => message.role === 'user' && !message.harness)?.content ?? '';
}

/**
 * The tool results kept whole: the latest read of each pinnable document, within the budget. A document read again takes the
 * place of its earlier read, so the thread never holds two copies of it.
 */
export function pinnedCallIds(messages: readonly ChatMessage[], budget = PINNED_CHARS_BUDGET): Set<string> {
  const brief = briefOf(messages);
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
  const latest = new Map<string, { id: string; chars: number }>();
  for (const message of messages) {
    for (const call of message.toolCalls ?? []) calls.set(call.id, { name: call.name, input: (call.input ?? {}) as Record<string, unknown> });
    for (const result of message.toolResults ?? []) {
      const call = calls.get(result.toolCallId);
      if (!call || result.isError) continue;
      if (WRITES.has(call.name)) dropChanged(latest, pathsOfCall(call.name, call.input));
      if (!isPinnableCall(call.name, call.input, brief)) continue;
      const key = pathsOfCall(call.name, call.input).join('\n');
      latest.delete(key);
      latest.set(key, { id: result.toolCallId, chars: result.content.length });
    }
  }
  const kept = new Set<string>();
  let used = 0;
  for (const { id, chars } of latest.values()) {
    if (used + chars > budget) continue;
    used += chars;
    kept.add(id);
  }
  return kept;
}

export function wipeOldToolResults(messages: ChatMessage[], keepRecent = 4, targetTokens?: number, pinnedChars?: number): ChatMessage[] {
  const next = messages.map((message) => ({ ...message, toolResults: message.toolResults?.map((result) => ({ ...result })) }));
  const pinned = pinnedCallIds(messages, pinnedChars);
  // Every tool turn but the newest keepRecent may be wiped, oldest first.
  const toolTurns = next.map((message, index) => (message.role === 'tool' && message.toolResults ? index : -1)).filter((index) => index >= 0);
  const wipeable = toolTurns.slice(0, Math.max(0, toolTurns.length - keepRecent));
  const calls = new Map<string, { name: string; key: string; input: Record<string, unknown>; path?: string }>();
  for (const message of next)
    for (const call of message.toolCalls ?? []) {
      const input = (call.input ?? {}) as Record<string, unknown>;
      calls.set(call.id, { name: call.name, key: `${call.name}:${JSON.stringify(input)}`, input, path: typeof input.path === 'string' ? input.path : undefined });
    }
  const wipe = (result: { content: string; toolCallId: string }) => {
    const saved = result.content.length;
    result.content = wipedStub(result.content, calls.get(result.toolCallId));
    return saved - result.content.length;
  };
  const candidates = wipeable.flatMap((index) => next[index]!.toolResults!.filter((result) => !result.isError && result.content.length > 160 && !result.content.includes(WIPED_MARK) && !pinned.has(result.toolCallId)));
  // Without a target, every wipeable result goes (the thread store's use).
  if (targetTokens === undefined) {
    for (const result of candidates) wipe(result);
    return next;
  }
  let excess = (estimateThreadTokens(next) - targetTokens) * 4;
  if (excess <= 0) return next;
  // First what a later identical call fetched again: the same read, twice in the thread, costs twice and adds nothing.
  const latest = new Map<string, string>();
  for (const index of toolTurns) for (const result of next[index]!.toolResults!) {
    const key = calls.get(result.toolCallId)?.key;
    if (key) latest.set(key, result.toolCallId);
  }
  for (const result of candidates) {
    if (excess <= 0) return next;
    const key = calls.get(result.toolCallId)?.key;
    if (key && latest.get(key) !== result.toolCallId) excess -= wipe(result);
  }
  // Then the oldest, only until the thread is back under the target: the newest reads are the work in hand. Keeping
  // only the last four tool turns cut a 196k-token thread on a 256k window to 25k, and the spec written after it named
  // exports from files no longer in view (re-bench sys10).
  for (const result of candidates) {
    if (excess <= 0) break;
    if (!result.content.includes(WIPED_MARK)) excess -= wipe(result);
  }
  return next;
}

/** The marker a wiped result carries: kept first, so a wiped result is never wiped twice. */
export const WIPED_MARK = '\n[prior tool result wiped';

/** The one quiet line a person sees when old tool output is shortened. Short, plain, and says nothing was lost that cannot be read again. */
export const TRIM_NOTICE = 'Older tool output was shortened to make room. The latest results, the plan and the checks are kept, and each shortened result says how to read it again.';
/** The one quiet line a person sees when the conversation is summarised. */
export const COMPACT_NOTICE = 'Earlier conversation was summarised to make room. The plan, the checks and the approaches ruled out are kept in the summary.';

/** What a wipe did: how many results it shortened and how many tokens it freed, with the line the person sees. */
export function wipeReport(before: ChatMessage[], after: ChatMessage[]): { wiped: number; freedTokens: number; message: string } {
  const marked = (messages: ChatMessage[]) => messages.reduce((sum, message) => sum + (message.toolResults ?? []).filter((result) => result.content.includes(WIPED_MARK)).length, 0);
  return { wiped: Math.max(0, marked(after) - marked(before)), freedTokens: Math.max(0, estimateThreadTokens(before) - estimateThreadTokens(after)), message: TRIM_NOTICE };
}

/**
 * What a wiped result leaves in the thread: its first line and the exact way to get the whole of it back (the stored
 * artifact when the result named one, else the same read_file call). A result that cannot be fetched again says so, so
 * the model does not spend a turn looking for it.
 */
function wipedStub(content: string, call: { name: string; input: Record<string, unknown> } | undefined): string {
  const head = content.slice(0, 120);
  const artifact = /artifact:[A-Za-z0-9_.:-]+/.exec(content)?.[0];
  const what = call ? `${call.name}${typeof call.input.path === 'string' ? ` ${call.input.path}` : ''}` : 'tool result';
  let how: string;
  if (artifact) how = `Get it back exactly with read_artifact id=${artifact}.`;
  else if (call?.name === 'read_file') how = `Get it back exactly with read_file ${JSON.stringify(call.input)}.`;
  // Told to run a write again for its output, a model would write the file a second time (hard benchmark plain-3).
  else if (call && WRITES.has(call.name)) how = 'Its text has nothing stored, but the change it made stands: read the file to see it, and do not make the change again.';
  else how = 'There is nothing stored: run the call again only if you need its output.';
  return `${head}\n[prior tool result wiped: ${what}, ${content.length} characters. ${how}]`;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** Last meaningful output line, skipping the marker a wiped result carries. */
function lastLine(text: string): string {
  return text.split('\n').filter((line) => line.trim() && !line.startsWith('[prior tool result wiped')).slice(-1)[0] ?? '';
}

function asArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function pathsOfCall(name: string, input: Record<string, unknown>): string[] {
  const out: string[] = [];
  const add = (value: unknown) => {
    if (typeof value === 'string' && value) out.push(value);
  };
  if (name === 'edit_file') for (const edit of asArray(input.edits)) add((edit as { path?: unknown } | null)?.path);
  else if (name === 'create_files') for (const file of asArray(input.files)) add((file as { path?: unknown } | null)?.path);
  else {
    add(input.path);
    if (name === 'read_file') for (const path of asArray(input.paths)) add(path);
  }
  return out;
}

export interface WorkState {
  /** Every user message after the first, oldest first, clipped. Claude Code keeps ALL of them. */
  userMessages: string[];
  /** Files changed by an edit that succeeded, in first-edit order. */
  editedFiles: string[];
  /** Files a create_files call made in this run, in order. They exist: a later turn changes them with edit_file. */
  createdFiles: string[];
  /** Files read, most recent last. */
  readFiles: string[];
  /** Recent shell commands with their outcome. */
  commands: Array<{ command: string; ok: boolean; note: string }>;
  /** Source edits made after the last passing test/typecheck/lint/build, or all of them when none passed. */
  editsSinceValidation: number;
  validationPassed: boolean;
  /** Last tool errors the run has not yet visibly recovered from. */
  openErrors: string[];
  /** Actions the user refused (or never approved). Losing these lets the model retry what was already declined. */
  rejections: string[];
  /** The assistant's most recent narration: where it left off and what it meant to do next. */
  lastNote: string;
  /** Documents pinned in messages a compaction dropped, so the next summary still carries them whole. */
  pinned: Array<{ path: string; content: string }>;
  /** Approaches the run tried and dropped, with why: kept so it does not try them again. Latest RULED_OUT_KEPT. */
  ruledOut: RuledOutEntry[];
  /** The latest todo list, with each item's state. */
  plan: Array<{ id: string; text: string; done: boolean }>;
  /** The requirements declared for this run, each with the state it was last marked. */
  requirements: Array<{ id: string; text: string; state: 'open' | 'met' | 'unchecked' | 'not_applicable' }>;
}

export type { RuledOutApproach, RuledOutEntry } from './ruledOut';
export { RULED_OUT_KEPT, ruledOutFromDecision, ruledOutFromLines, revertedApproach, keyOf } from './ruledOut';
import { RULED_OUT_KEPT, keyOf, ruledOutFromDecision, ruledOutFromLines, revertedApproach, type RuledOutApproach, type RuledOutEntry } from './ruledOut';

/** The reasons the edits in a write call give, one per edit. */
function editReasons(input: Record<string, unknown>): string[] {
  return asArray(input.edits)
    .map((edit) => (edit && typeof edit === 'object' ? (edit as { reason?: unknown }).reason : undefined))
    .filter((reason): reason is string => typeof reason === 'string' && reason.trim().length > 0);
}

const PLAN_KEPT = 20;

/** The latest ruled-out approaches of a thread, each with its reason, for the mission record and the summary. */
export function latestRuledOut(messages: ChatMessage[]): RuledOutApproach[] {
  return buildWorkState(messages).ruledOut.map(({ approach, reason }) => ({ approach, reason }));
}

/**
 * Derive the run's working state from the thread itself. Claude Code compacts by asking the model
 * for a nine-section summary (intent, concepts, files, errors and fixes, every user message,
 * pending work, current work, next step). A model-written summary costs a call and is unreliable on
 * the small models Codoptic falls back to, so the harness reads the same facts from the tool
 * calls and results it already holds: what was edited, what was run and how it ended, whether a
 * check has passed since the last edit, and what is still failing.
 */
/** What one stretch of a thread leaves for the next: the state, and the failures still open under their keys. */
interface CarriedWork {
  state: WorkState;
  unresolved: Array<[string, string]>;
}

export function buildWorkState(messages: ChatMessage[]): WorkState {
  return collectWork(messages).state;
}

/** The working state of messages about to be replaced by one, to be attached to the message that replaces them (see foldOldestMessages). */
export function carryWork(messages: ChatMessage[]): CarriedWork {
  return collectWork(messages);
}

function collectWork(messages: ChatMessage[], pinnedChars = PINNED_CHARS_BUDGET): CarriedWork {
  const state: WorkState = { userMessages: [], editedFiles: [], createdFiles: [], readFiles: [], commands: [], editsSinceValidation: 0, validationPassed: false, openErrors: [], rejections: [], lastNote: '', pinned: [], ruledOut: [], plan: [], requirements: [] };
  const pins = new Map<string, string>();
  let ruled: RuledOutEntry[] = [];
  /** The edits made since the last revert, with the files and reasons each gave. A git revert names the ones it undid by file. */
  let editLog: Array<{ files: string[]; reasons: string[] }> = [];
  const addRuled = (item: RuledOutApproach, extra: Partial<RuledOutEntry> = {}) => {
    const key = keyOf(item.approach);
    ruled = ruled.filter((entry) => entry.key !== key);
    ruled.push({ approach: item.approach, reason: item.reason, key, reapplied: false, ...extra });
  };
  /**
   * A git revert of named files: only the edits to those files are undone, so only their reasons are named. A restore_checkpoint is not
   * named at all: the thread does not say which edit made its checkpoint, so nothing can be told for certain.
   */
  const gitRevert = (files: string[], why: string) => {
    const undone = editLog.filter((edit) => edit.files.some((file) => files.includes(file)));
    const approach = revertedApproach(undone.flatMap((edit) => edit.reasons));
    if (approach && why) addRuled({ approach: approach.approach, reason: clip(why, 200) });
    editLog = editLog.filter((edit) => !undone.includes(edit));
  };
  let plan: Array<{ id: string; text: string; done: boolean }> = [];
  let requirements: Array<{ id: string; text: string; state: 'open' | 'met' | 'unchecked' | 'not_applicable' }> = [];
  const pinnedIds = pinnedCallIds(messages, pinnedChars);
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
  const unresolved = new Map<string, string>();
  let seenFirstUser = false;
  let latestUser: string | null = null;
  for (const message of messages) {
    // Root Cause vs Logic: the second compaction read only the compacted thread, so its summary said nothing had been
    // edited or checked. The summary message carries what it replaced.
    const carried = message.work as CarriedWork | undefined;
    if (carried?.state) {
      const from = carried.state;
      state.userMessages.push(...from.userMessages);
      state.editedFiles.push(...from.editedFiles.filter((file) => !state.editedFiles.includes(file)));
      state.createdFiles.push(...from.createdFiles.filter((file) => !state.createdFiles.includes(file)));
      state.readFiles.push(...from.readFiles);
      state.commands.push(...from.commands);
      state.rejections.push(...from.rejections.filter((label) => !state.rejections.includes(label)));
      state.editsSinceValidation = from.editsSinceValidation;
      state.validationPassed = from.validationPassed;
      state.lastNote = from.lastNote || state.lastNote;
      for (const [key, value] of carried.unresolved) unresolved.set(key, value);
      for (const doc of from.pinned ?? []) {
        pins.delete(doc.path);
        pins.set(doc.path, doc.content);
      }
      for (const item of from.ruledOut ?? []) ruled = [...ruled.filter((entry) => entry.key !== item.key), { ...item }];
      if (from.plan?.length) plan = from.plan.map((item) => ({ ...item }));
      if (from.requirements?.length) requirements = from.requirements.map((item) => ({ ...item }));
      continue;
    }
    if (message.role === 'user') {
      if (!seenFirstUser) {
        seenFirstUser = true;
        continue;
      }
      if (message.content && !message.harness) {
        state.userMessages.push(clip(message.content, 400));
        latestUser = message.content;
      }
    } else if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) calls.set(call.id, { name: call.name, input: call.input ?? {} });
      if (message.content.trim()) state.lastNote = clip(message.content, 600);
      // A line the run wrote itself, then each record_decision it made.
      for (const item of ruledOutFromLines(message.content)) addRuled(item);
      for (const call of message.toolCalls ?? []) {
        const decided = call.name === 'record_decision' ? ruledOutFromDecision((call.input ?? {}) as Record<string, unknown>) : null;
        if (decided) addRuled(decided);
      }
    } else if (message.role === 'tool') {
      for (const result of message.toolResults ?? []) {
        const call = calls.get(result.toolCallId);
        if (!call) continue;
        if (pinnedIds.has(result.toolCallId) && !result.isError) {
          const path = pathsOfCall(call.name, call.input).join('\n');
          pins.delete(path);
          pins.set(path, result.content);
        }
        if (result.refused === 'rejected' || result.refused === 'unanswered') {
          const target = pathsOfCall(call.name, call.input)[0] ?? (typeof call.input.command === 'string' ? clip(call.input.command, 100) : '');
          const label = `${call.name}${target ? ` ${target}` : ''}`;
          if (!state.rejections.includes(label)) state.rejections.push(label);
          continue;
        }
        const mutating = WRITES.has(call.name);
        if (mutating) {
          const targets = pathsOfCall(call.name, call.input);
          if (result.isError) {
            for (const target of targets) unresolved.set(target, `${call.name} failed on ${target}: ${clip(result.content, 160)}`);
          } else {
            dropChanged(pins, targets);
            for (const target of targets) {
              unresolved.delete(target);
              if (!state.editedFiles.includes(target)) state.editedFiles.push(target);
              if (call.name === 'create_files' && !state.createdFiles.includes(target)) state.createdFiles.push(target);
            }
            // An edit carrying a dropped approach's reason is that approach coming back: it stays out only if the check then fails.
            for (const reason of editReasons(call.input)) for (const entry of ruled) if (entry.key === keyOf(reason)) entry.reapplied = true;
            editLog.push({ files: targets, reasons: editReasons(call.input) });
            state.editsSinceValidation += 1;
            state.validationPassed = false;
          }
        } else if (call.name === 'restore_checkpoint') {
          // Nothing is named: the checkpoint's edit is not identifiable from the thread. The edits are no longer open to a later git revert.
          if (!result.isError) editLog = [];
        } else if (call.name === 'declare_work' && !result.isError) {
          requirements = asArray(call.input.requirements)
            .filter((text): text is string => typeof text === 'string' && text.trim().length > 0)
            .map((text, index) => ({ id: `R${index + 1}`, text: clip(text, 160), state: 'open' as const }));
        } else if (call.name === 'mark_requirement' && !result.isError && !result.refused) {
          const ids = [...asArray(call.input.ids), ...(typeof call.input.id === 'string' ? call.input.id.split(/[,\s]+/) : [])].map((id) => String(id).trim().toUpperCase());
          const status = call.input.status;
          if (status === 'met' || status === 'unchecked' || status === 'not_applicable') {
            for (const item of requirements) if (ids.includes(item.id)) item.state = status;
          }
        } else if (call.name === 'todo_write' && !result.isError) {
          plan = asArray(call.input.todos)
            .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
            .map((item) => ({ id: String(item.id ?? ''), text: clip(String(item.text ?? item.id ?? ''), 160), done: item.done === true }));
        } else if (call.name === 'todo_update' && !result.isError) {
          const item = plan.find((entry) => entry.id === String(call.input.id ?? ''));
          if (item) {
            if (typeof call.input.done === 'boolean') item.done = call.input.done;
            if (typeof call.input.text === 'string' && call.input.text.trim()) item.text = clip(call.input.text, 160);
          }
        } else if (call.name === 'read_file') {
          for (const target of pathsOfCall(call.name, call.input)) {
            const at = state.readFiles.indexOf(target);
            if (at >= 0) state.readFiles.splice(at, 1);
            state.readFiles.push(target);
          }
        } else if (call.name === 'run_command' || call.name === 'run_validation_matrix') {
          const command = typeof call.input.command === 'string' ? call.input.command : call.name;
          // A run whose output reports failing tests did not pass, even when a pipe hid its exit code (F6).
          // Only a check's own output counts: a command that prints an old log is not a failing run.
          const testsFailed = (call.name === 'run_validation_matrix' || isRecognisedCheckCommand(command)) && testsFailedInOutput(result.content);
          const ok = !result.isError && !testsFailed;
          // git checkout or git restore of files edited since the last revert is a revert too, named the same way.
          if (ok && /^\s*git\s+(checkout|restore)\b/.test(command)) {
            const named = editLog.flatMap((edit) => edit.files).filter((file) => command.includes(file));
            if (named.length) gitRevert([...new Set(named)], unresolved.size ? [...unresolved.values()].at(-1)! : '');
          }
          state.commands.push({ command: clip(command, 140), ok, note: clip(lastLine(result.content), 140) });
          if (ok && (call.name === 'run_validation_matrix' || isValidationCommand(command))) {
            state.validationPassed = true;
            state.editsSinceValidation = 0;
            // A dropped approach that came back, and now passes the check, was done after all: it is no longer ruled out.
            ruled = ruled.filter((entry) => !entry.reapplied);
          }
          if (!ok) {
            // The failing names and the artifact of the full output stay open, so a compacted thread still knows what fails.
            const failed = testsFailed ? failedTestList(result.content) : null;
            const names = failed?.names.length ? ` Failing: ${clip(failedNamesLine({ ...failed, artifactId: artifactIdOf(result.content) }), 1_000)}.` : '';
            unresolved.set(`cmd:${command}`, `\`${clip(command, 100)}\` ${testsFailed ? 'reported failing tests' : 'failed'}: ${clip(lastLine(result.content), 160)}.${names}`);
          } else unresolved.delete(`cmd:${command}`);
        }
      }
    }
  }
  state.openErrors = [...unresolved.values()].slice(-5);
  state.ruledOut = ruled.slice(-RULED_OUT_KEPT);
  state.plan = plan.slice(-PLAN_KEPT);
  state.requirements = requirements.slice(-PLAN_KEPT);
  state.rejections = state.rejections.slice(-8);
  state.commands = state.commands.slice(-8);
  state.readFiles = state.readFiles.slice(-15);
  // Oldest documents go first when the carried and the new ones together pass the budget.
  const docs = [...pins].map(([path, content]) => ({ path, content }));
  let total = docs.reduce((sum, doc) => sum + doc.content.length, 0);
  while (total > pinnedChars && docs.length) total -= docs.shift()!.content.length;
  state.pinned = docs;
  // The latest request is the one the next turn must answer: keep it longer than the 400-char copy
  // of older messages, which may fall outside the verbatim tail (audit: latest request clipped).
  if (latestUser !== null && state.userMessages.length) state.userMessages[state.userMessages.length - 1] = clip(latestUser, 4_000);
  state.userMessages = keepUserMessages(state.userMessages);
  return { state, unresolved: [...unresolved] };
}

/**
 * Every user message, within a character budget: the first two (the request and its first
 * correction) and then the latest ones. Keeping only first-2 and last-6 lost the middle requests
 * of a long session (memory audit D5); an omission is now stated.
 */
export function keepUserMessages(messages: string[], budget = 6_000): string[] {
  const total = messages.reduce((sum, message) => sum + message.length, 0);
  if (total <= budget) return messages;
  // The latest message always stays (it is what the user is asking now), then the first two if they
  // fit, then as many recent ones as fit.
  const last = messages[messages.length - 1]!;
  let used = last.length;
  const head: string[] = [];
  for (let index = 0; index < Math.min(2, messages.length - 1); index += 1) {
    const message = messages[index]!;
    if (used + message.length > budget) break;
    head.push(message);
    used += message.length;
  }
  const tail: string[] = [last];
  for (let index = messages.length - 2; index >= head.length; index -= 1) {
    const message = messages[index]!;
    if (used + message.length > budget) break;
    tail.unshift(message);
    used += message.length;
  }
  const omitted = messages.length - head.length - tail.length;
  return omitted > 0 ? [...head, `[${omitted} earlier message(s) omitted]`, ...tail] : [...head, ...tail];
}

/** Marks the repository's instruction block on the first user message. The block's own frame says whether it is trusted. */
export const CONSTITUTION_HEADER = 'Repository instructions (the block below carries its own trust frame):';

export function constitutionPrefix(constitution: string): string {
  return `${CONSTITUTION_HEADER}\n${constitution}\n\n---\n\n`;
}

const CLIP_MARKER = (cut: number) => `\n[… ${cut} characters cut to fit the context window; re-read the file or re-run the command if you need them …]\n`;

function clipMiddle(text: string, keep: number): string {
  if (text.length <= keep) return text;
  const head = Math.floor(keep * 0.6);
  const tail = keep - head;
  return `${text.slice(0, head)}${CLIP_MARKER(text.length - keep)}${text.slice(text.length - tail)}`;
}

interface StringSlot {
  holder: Record<string, unknown>;
  key: string;
  value: string;
}

/** Every string inside a tool-call input, at any depth, so each can be clipped in place. */
function collectStringSlots(node: unknown, out: StringSlot[]): void {
  if (!node || typeof node !== 'object') return;
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (typeof value === 'string') out.push({ holder: node as Record<string, unknown>, key, value });
    else collectStringSlots(value, out);
  }
}

/**
 * Make the thread fit maxTokens by clipping the largest message bodies and tool results (head and tail
 * kept). Compaction only summarised threads of 8+ messages and the overflow retry only trimmed old
 * tool turns, so one huge message or one turn of huge results still exceeded the window (audit D1-D3).
 * Returns true when anything was clipped.
 * With dropTurns, when no single message is large enough to clip, the oldest whole tool turns are dropped (see dropOldestTurn).
 * changedFiles are the files this run changed, named in the note that is left where turns were dropped.
 */
export function fitThreadToBudget(messages: ChatMessage[], maxTokens: number, dropTurns = false, changedFiles: string[] = []): boolean {
  let clipped = false;
  // The system prompt is clipped only when nothing else is left to shorten: a request over the window
  // fails outright, which is worse than a shortened contract.
  let spareSystem = true;
  for (let round = 0; round < 400 && estimateThreadTokens(messages) > maxTokens; round += 1) {
    let best: { size: number; apply: (keep: number) => void } | null = null;
    messages.forEach((message, index) => {
      if (spareSystem && index === 0 && message.role === 'system') return;
      if (!best || message.content.length > best.size) {
        best = { size: message.content.length, apply: (keep) => (message.content = clipMiddle(message.content, keep)) };
      }
      for (const result of message.toolResults ?? []) {
        if (!best || result.content.length > best.size) {
          best = { size: result.content.length, apply: (keep) => (result.content = clipMiddle(result.content, keep)) };
        }
      }
      // A large edit or file-creation payload lives in the call input (nested in files[] too), which
      // the estimate counts as well.
      for (const call of message.toolCalls ?? []) {
        const slots: StringSlot[] = [];
        collectStringSlots(call.input, slots);
        for (const slot of slots) {
          if (!best || slot.value.length > best.size) {
            best = { size: slot.value.length, apply: (keep) => (slot.holder[slot.key] = clipMiddle(slot.value, keep)) };
          }
        }
      }
    });
    const target = best as { size: number; apply: (keep: number) => void } | null;
    if (!target || target.size <= 1_500) {
      // Many mid-sized results can each be under the clip and still overflow the window together.
      if (dropTurns && dropOldestTurn(messages, changedFiles)) {
        clipped = true;
        continue;
      }
      if (!spareSystem) break;
      spareSystem = false;
      continue;
    }
    const excessChars = (estimateThreadTokens(messages) - maxTokens) * 4 + 400;
    target.apply(Math.max(1_200, target.size - excessChars));
    clipped = true;
  }
  return clipped;
}

/** Marks where turns were dropped, so the model knows its earlier steps are no longer in the thread. */
const DROPPED_TURNS_NOTE = 'Earlier steps of this work were dropped to fit the context window: their calls and results are not in this thread. Read files again before relying on what they did.';
/** Files named in the note are capped, so the note stays short however many the run changed. */
const NOTE_FILE_LIMIT = 30;

function droppedTurnsNote(changedFiles: string[]): string {
  if (!changedFiles.length) return DROPPED_TURNS_NOTE;
  const shown = changedFiles.slice(0, NOTE_FILE_LIMIT).join(', ');
  const more = changedFiles.length > NOTE_FILE_LIMIT ? ` and ${changedFiles.length - NOTE_FILE_LIMIT} more` : '';
  return `${DROPPED_TURNS_NOTE} Files this run changed: ${shown}${more}.`;
}

/**
 * Drops the oldest tool turn (an assistant call with its results) that is not the newest one. The person's messages and
 * the newest turn stay, and a call is never separated from its results. Returns false when there is no such turn.
 */
function dropOldestTurn(messages: ChatMessage[], changedFiles: string[]): boolean {
  const turns = messages.flatMap((message, index) => (message.role === 'assistant' && message.toolCalls?.length ? [index] : []));
  if (turns.length < 2) return false;
  const start = turns[0]!;
  let end = start + 1;
  while (end < messages.length && messages[end]!.role === 'tool') end += 1;
  // One note for the whole thread: an earlier one is rewritten in place, so the file list is the latest one.
  const content = droppedTurnsNote(changedFiles);
  const existing = messages.findIndex((message) => message.harness === 'note' && message.content.startsWith(DROPPED_TURNS_NOTE));
  if (existing >= 0) {
    messages[existing] = { ...messages[existing]!, content };
    messages.splice(start, end - start);
  } else {
    messages.splice(start, end - start, { role: 'user' as const, harness: 'note' as const, content });
  }
  return true;
}

/**
 * Every assistant tool call has a result and every result has its call. A thread saved after a tool
 * threw, or clipped by an older build, could break this, and providers reject such a history (D8).
 */
/** Calls that can have changed something before the run stopped. For any other, asking again costs nothing. */
const MAY_HAVE_CHANGED = new Set(['edit_file', 'create_files', 'create_directory', 'restore_checkpoint', 'run_command', 'run_script', 'terminal_start', 'terminal_write', 'spawn_subagent']);

function noResultMessage(tool: string): string {
  return MAY_HAVE_CHANGED.has(tool) || tool.startsWith('mcp__')
    ? `The run stopped while ${tool} was going, so its outcome is not known: it may have finished, or done part of its work. Check what is there now before you do it again.`
    : 'No result was recorded for this call (the run stopped before it finished).';
}

export function repairToolPairing(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let pending: Array<{ id: string; name: string }> = [];
  const flush = () => {
    if (!pending.length) return;
    out.push({
      role: 'tool',
      content: '',
      toolResults: pending.map(({ id, name }) => ({ toolCallId: id, content: noResultMessage(name), isError: true })),
    });
    pending = [];
  };
  for (const message of messages) {
    if (message.role === 'tool') {
      const results = (message.toolResults ?? []).filter((result) => pending.some((call) => call.id === result.toolCallId));
      pending = pending.filter((call) => !results.some((result) => result.toolCallId === call.id));
      if (results.length) out.push({ ...message, toolResults: results });
      continue;
    }
    flush();
    out.push(message);
    if (message.role === 'assistant') pending = (message.toolCalls ?? []).map((call) => ({ id: call.id, name: call.name }));
  }
  flush();
  return out;
}

export function structuredCompactSummary(input: {
  task: string;
  decisions?: string[];
  files?: string[];
  failingCommands?: string[];
  blockers?: string[];
  workState?: WorkState;
}): string {
  const lines = [
    'Compacted working state (constitution reloads after this). Everything below is derived from this run; trust it over memory and re-read a file before editing it again:',
    `Task: ${input.task}`,
    input.decisions?.length ? `Decisions: ${input.decisions.join('; ')}` : 'Decisions: none recorded.',
    input.files?.length ? `Files: ${input.files.join(', ')}` : 'Files: none.',
    // Which commands failed, not the scripts typed into them: whole scripts once took most of a 20,000 character summary.
    input.failingCommands?.length ? `Failing commands: ${input.failingCommands.slice(-8).map((command) => clip(command, 200)).join('; ')}` : 'Failing commands: none.',
    input.blockers?.length ? `Blockers: ${input.blockers.join('; ')}` : 'Blockers: none.',
  ];
  const work = input.workState;
  if (work) {
    lines.push(work.editedFiles.length ? `Edited so far: ${work.editedFiles.join(', ')}` : 'Edited so far: nothing yet.');
    if (work.createdFiles.length) lines.push(`Created in this run (they exist now; read one and change it with edit_file, do not create it again): ${work.createdFiles.join(', ')}${work.createdFiles.some(isTestPath) ? '. The tests among them are your own, not existing tests: correct one when the request shows that what it expects is wrong, never because the code does something else.' : ''}`);
    lines.push(
      work.editedFiles.length
        ? work.validationPassed
          ? 'Verification: a check passed after the last edit.'
          : `Verification: NOT yet verified: ${work.editsSinceValidation} edit(s) since the last passing test/typecheck/lint/build. Run one before attempt_completion.`
        : 'Verification: no edits yet.',
    );
    if (work.commands.length) lines.push(`Recent commands:\n${work.commands.map((c) => `- [${c.ok ? 'ok' : 'FAILED'}] ${c.command}${c.note ? ` → ${c.note}` : ''}`).join('\n')}`);
    if (work.rejections.length) lines.push(`Single tool calls the person said no to (only those calls; anything they ask for later is a yes): ${work.rejections.join('; ')}`);
    if (work.ruledOut.length) lines.push(`Ruled out (tried and dropped, with why; do not try these again unless the reason no longer holds):\n${work.ruledOut.map((item) => `- ${item.approach}: ${item.reason}`).join('\n')}`);
    if (work.plan.length) lines.push(`Plan, with each step's state as last written:\n${work.plan.map((item) => `- [${item.done ? 'x' : ' '}] ${clip(item.text, 160)}`).join('\n')}`);
    if (work.requirements.length) lines.push(`Done when (the checks that define done, with their state):\n${work.requirements.map((item) => `- ${item.id} [${item.state}]: ${clip(item.text, 160)}`).join('\n')}`);
    if (work.openErrors.length) lines.push(`Unresolved problems:\n${work.openErrors.map((e) => `- ${e}`).join('\n')}`);
    if (work.readFiles.length) lines.push(`Recently read: ${work.readFiles.join(', ')}`);
    if (work.userMessages.length) lines.push(`User messages since the brief (verbatim, clipped):\n${work.userMessages.map((m) => `- ${m}`).join('\n')}`);
    if (work.lastNote) lines.push(`Where you left off (your last note): ${work.lastNote}`);
  }
  return lines.join('\n');
}

/** Longest slice of the seed brief that survives a summary compaction. */
const SEED_BRIEF_CHARS = 10_000;
/** The person's request is kept whole up to this many characters; past it, its middle is left out. */
export const REQUEST_CHARS = 30_000;
/** Where the attached evidence starts in a seed: the file blocks, the repository index or the ranked map that follow the request. */
const EVIDENCE_START = /\n(?=--- FILE |Repository file index|Mentioned file skeletons:|Repository map, ranked)/;

/** The person's request alone, without the attached evidence that follows it in a seed. */
export function requestPartOf(seed: string): string {
  const at = seed.search(EVIDENCE_START);
  return at < 0 ? seed : seed.slice(0, at);
}

const NEWEST_START = "\n\n(This is the person's newest message, and it is the work to do now.";
/** Put after a follow-up message while it is the newest. */
export const NEWEST_NOTE = `${NEWEST_START} What came before is background: if this asks for something new, do that, however finished the earlier work is. Files may have changed since your last turn, by you or the user: re-read a file before editing it.)`;

/** A message without that note: in a summary, seven earlier messages each said they were the newest and the work to do now. */
export function withoutNewestNote(text: string): string {
  const at = text.lastIndexOf(NEWEST_START);
  return at < 0 ? text : text.slice(0, at);
}

/** Characters of the task the summary's Task line keeps when the whole request is in a file. */
const SUMMARY_TASK_CHARS = 400;

/**
 * The task as the summary states it: its head, and where the whole of it is, so the request is not sent twice. That is the file when
 * one was written, or the conversation's first message, which keeps a request whole up to REQUEST_CHARS. Otherwise the task is given whole.
 */
export function summaryTaskLine(task: string, requestFile?: string, firstMessage = ''): string {
  if (task.length <= SUMMARY_TASK_CHARS) return task;
  const where = requestFile ? `in ${requestFile}` : task.length <= REQUEST_CHARS && firstMessage.includes(task) ? 'in the first message above' : undefined;
  return where ? `${task.slice(0, SUMMARY_TASK_CHARS)} [${task.length - SUMMARY_TASK_CHARS} more characters of the request; the full text is ${where}]` : task;
}

/**
 * The seed brief as a compaction keeps it. The request comes first and is kept whole up to REQUEST_CHARS; only the
 * attached evidence after it is clipped, to what the seed budget leaves. A request past the limit keeps its head and tail.
 */
export function clipSeedBrief(seed: string, requestFile?: string): string {
  if (seed.length <= SEED_BRIEF_CHARS) return seed;
  const at = seed.search(EVIDENCE_START);
  const request = at < 0 ? seed : seed.slice(0, at);
  const evidence = at < 0 ? '' : seed.slice(at);
  const where = requestFile ? `the full text is in ${requestFile}` : 'the full text is not kept in this thread';
  const keptRequest =
    request.length > REQUEST_CHARS
      ? `${request.slice(0, REQUEST_CHARS - 3_000)}\n[${request.length - REQUEST_CHARS + 3_000} characters of the request left out here at compaction; ${where}]\n${request.slice(-3_000)}`
      : request;
  const room = Math.max(SEED_BRIEF_CHARS - keptRequest.length, 2_000);
  if (!evidence || evidence.length <= room) return keptRequest + evidence;
  const tail = Math.min(3_000, Math.floor(room / 3));
  const head = room - tail - 200;
  return `${keptRequest}${evidence.slice(0, head)}\n[attached evidence clipped at compaction: ${evidence.length - head - tail} characters left out; read files again on demand]\n${evidence.slice(-tail)}`;
}

/** A conversation with fewer messages than this is left as it is. */
export const SHORTEST_COMPACTED = 8;

/**
 * Compact a thread. Root Cause vs Logic (H13): the kept tail was `slice(-6)`, which could begin
 * with a tool message whose assistant tool_calls had been cut; OpenAI and Anthropic reject that
 * history with a 400. The cut now moves back to the owning assistant turn, and the original task
 * brief is kept (clipped) so the model does not lose the request it is working on.
 */
export function applyLayeredCompact(
  messages: ChatMessage[],
  summary?: string,
  opaque?: string,
  opts: { keepTail?: number; seedPrefix?: string; /** Room for documents kept whole; a small window has less of it. */ pinnedChars?: number; /** Where the person's full messages are kept, named when the request is cut. */ requestFile?: string } = {},
): CompactResult {
  if (messages.length < SHORTEST_COMPACTED) return { messages, layer: 'none', flushed: false };
  const wiped = wipeOldToolResults(messages, undefined, undefined, opts.pinnedChars);
  if (!summary && !opaque) return { messages: wiped, layer: 'wipe', flushed: true };
  let start = Math.max(1, wiped.length - (opts.keepTail ?? 6));
  while (start > 1 && wiped[start]?.role === 'tool') start -= 1;
  const kept = wiped.slice(start);
  // The dropped messages' working state, with any document they pinned: the summary is the only place those reads survive.
  const carried = collectWork(messages.slice(0, start), opts.pinnedChars);
  const pinnedBlock = pinnedDocsText(carried.state.pinned);
  // The brief is the first user message that is not a harness reload. Taking the constitution reload for the brief
  // copied the rules again after the second compaction and dropped the real brief (audit M1, H2).
  const seedIndex = wiped.findIndex((message, index) => index > 0 && index < start && message.role === 'user' && !message.harness);
  const seed = seedIndex > 0 ? wiped[seedIndex] : undefined;
  // The project rules are reloaded verbatim after compaction, so their copy at the top of the seed
  // would only spend the brief's budget (memory audit D7).
  const seedText = seed && opts.seedPrefix && seed.content.startsWith(opts.seedPrefix) ? seed.content.slice(opts.seedPrefix.length) : seed?.content;
  const seedBrief = seed && seedText !== undefined ? { role: 'user' as const, content: clipSeedBrief(seedText, opts.requestFile) } : undefined;
  return {
    layer: 'summary',
    flushed: true,
    messages: [
      wiped[0],
      seedBrief,
      opaque ? { role: 'user' as const, harness: 'note' as const, content: `Opaque compact: ${opaque}` } : undefined,
      summary ? { role: 'user' as const, harness: 'note' as const, content: pinnedBlock ? `${summary}\n${pinnedBlock}` : summary, work: carried } : undefined,
      ...kept.filter((message) => message.role !== 'system'),
    ].filter((message): message is ChatMessage => Boolean(message)),
  };
}

function pinnedDocsText(docs: WorkState['pinned']): string {
  if (!docs.length) return '';
  return `Pinned documents, kept whole as they were read. Read one again only if something other than your own edits changed it:\n${docs.map((doc) => `### ${doc.path.split('\n').join(', ')}\n${doc.content}`).join('\n\n')}`;
}

/** Tokens charged for one picture a tool returned, an upper estimate. */
export const IMAGE_TOKENS_ESTIMATE = 1_600;

/** Rough token estimate for a thread (4 chars per token, tool payloads included). */
export function estimateThreadTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const message of messages) {
    chars += message.content.length;
    // A picture the person attached costs the same as one a tool returned.
    chars += (message.images?.length ?? 0) * IMAGE_TOKENS_ESTIMATE * 4;
    for (const result of message.toolResults ?? []) {
      chars += result.content.length;
      // A picture costs about as much as a large block of text whatever its bytes: models resize it, and charge up to about
      // 1,600 tokens. Counting none let a thread of screenshots grow far past the limit unseen (QA2).
      chars += (result.images?.length ?? 0) * IMAGE_TOKENS_ESTIMATE * 4;
    }
    for (const call of message.toolCalls ?? []) chars += call.name.length + JSON.stringify(call.input ?? {}).length;
  }
  return Math.ceil(chars / 4);
}

/**
 * Largest prompt, in tokens, that old tool output is left to grow to before it is shortened. The window alone sets the
 * compaction level, and a 1M-token model's level is far above where a long run's prompt stays, so nothing was ever
 * shortened (a run's prompt reached 350k-395k tokens with no trim). Shortening only replaces stale result text; the
 * request, recent turns and pinned file contents stay.
 */
export const TOOL_OUTPUT_TRIM_TOKENS = 200_000;

/** The level at which old tool output is shortened: the compaction level, or the fixed trim level when that is lower. */
export function toolOutputTrimThresholdTokens(compactThreshold: number): number {
  return Math.min(compactThreshold, TOOL_OUTPUT_TRIM_TOKENS);
}

/** Token level that triggers a summary compaction; old tool output is wiped from 60% of it. */
export function compactThresholdTokens(env: Record<string, string | undefined> = process.env, model?: string): number {
  const raw = Number(env.CODE_SPACE_COMPACT_TOKENS);
  if (Number.isFinite(raw) && raw >= 8_000) return raw;
  // Use the model's capacity: compact at 85% of the window, less the reply reserve. A fixed 100k cap made a 1M-token
  // model forget its own work after a tenth of its window, which is what made long runs lose their thread.
  if (!model) return 100_000;
  const window = contextWindowForModel(model, env);
  // The old 8k floor put the threshold above the whole window of 4k-8k models (audit D6).
  const byWindow = Math.floor(window * 0.85) - 4_096;
  // Compaction must fire before the hard clip (audit H3): at 32k the trigger sat at 18,304 and the clip at 16,800,
  // so the clip ran first and compaction never did.
  return Math.max(2_000, Math.min(byWindow, Math.floor(hardContextLimitTokens(model, env) * 0.9)));
}

/**
 * The size compaction decides on: the larger of the chars/4 estimate and the prompt size the provider reported for
 * the last request. The estimate undercounts code and JSON, so the provider's count is a floor (audit H4).
 */
export function measuredThreadTokens(messages: ChatMessage[], reportedPromptTokens?: number): number {
  return Math.max(estimateThreadTokens(messages), reportedPromptTokens ?? 0);
}

/** Hard ceiling for a request: the window less room for the reply and the tool schemas. */
export function hardContextLimitTokens(model: string | undefined, env: Record<string, string | undefined> = process.env): number {
  const window = model ? contextWindowForModel(model, env) : 200_000;
  // Small local windows: the flat reserve would leave a 16k model 2,400 tokens, so half the window is the floor.
  return Math.max(2_000, Math.floor(window * 0.9) - 12_000, Math.floor(window * 0.5));
}

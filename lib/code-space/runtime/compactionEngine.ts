import type { ChatMessage } from '@/lib/agent/providers';
import { contextWindowForModel } from './contextWindowManager';
import { isValidationCommand } from './completionEvidence';

export interface CompactResult {
  messages: ChatMessage[];
  layer: 'wipe' | 'summary' | 'none';
  flushed: boolean;
}

export function wipeOldToolResults(messages: ChatMessage[], keepRecent = 4): ChatMessage[] {
  let toolTurns = 0;
  const next = messages.map((message) => ({ ...message, toolResults: message.toolResults?.map((result) => ({ ...result })) }));
  for (let index = next.length - 1; index >= 0; index -= 1) {
    const message = next[index];
    if (!message || message.role !== 'tool' || !message.toolResults) continue;
    toolTurns += 1;
    if (toolTurns <= keepRecent) continue;
    for (const result of message.toolResults) {
      if (result.isError) continue;
      if (result.content.length <= 160) continue;
      result.content = `${result.content.slice(0, 120)}\n[prior tool result wiped; re-fetch via read_artifact/read_file]`;
    }
  }
  return next;
}

/** Messages the harness itself injects; they are not user intent and must not be quoted back. */
const SYNTHETIC_USER = /^(?:Constitution \(verbatim reload|Compacted working state|Opaque compact:|Todo board|Steering|\[original brief clipped)/i;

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
  else add(input.path);
  return out;
}

export interface WorkState {
  /** Every user message after the first, oldest first, clipped. Claude Code keeps ALL of them. */
  userMessages: string[];
  /** Files changed by an edit that succeeded, in first-edit order. */
  editedFiles: string[];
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
}

/**
 * Derive the run's working state from the thread itself. Claude Code compacts by asking the model
 * for a nine-section summary (intent, concepts, files, errors and fixes, every user message,
 * pending work, current work, next step). A model-written summary costs a call and is unreliable on
 * the small models Codoptic falls back to, so the harness reads the same facts from the tool
 * calls and results it already holds: what was edited, what was run and how it ended, whether a
 * check has passed since the last edit, and what is still failing.
 */
export function buildWorkState(messages: ChatMessage[]): WorkState {
  const state: WorkState = { userMessages: [], editedFiles: [], readFiles: [], commands: [], editsSinceValidation: 0, validationPassed: false, openErrors: [], rejections: [], lastNote: '' };
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
  const unresolved = new Map<string, string>();
  let seenFirstUser = false;
  for (const message of messages) {
    if (message.role === 'user') {
      if (!seenFirstUser) {
        seenFirstUser = true;
        continue;
      }
      if (message.content && !SYNTHETIC_USER.test(message.content)) state.userMessages.push(clip(message.content, 400));
    } else if (message.role === 'assistant') {
      for (const call of message.toolCalls ?? []) calls.set(call.id, { name: call.name, input: call.input ?? {} });
      if (message.content.trim()) state.lastNote = clip(message.content, 600);
    } else if (message.role === 'tool') {
      for (const result of message.toolResults ?? []) {
        const call = calls.get(result.toolCallId);
        if (!call) continue;
        if (result.isError && /^User rejected |was not approved within/.test(result.content)) {
          const target = pathsOfCall(call.name, call.input)[0] ?? (typeof call.input.command === 'string' ? clip(call.input.command, 100) : '');
          const label = `${call.name}${target ? ` ${target}` : ''}`;
          if (!state.rejections.includes(label)) state.rejections.push(label);
          continue;
        }
        const mutating = call.name === 'edit_file' || call.name === 'create_files' || call.name === 'apply_patch';
        if (mutating) {
          const targets = pathsOfCall(call.name, call.input);
          if (result.isError) {
            for (const target of targets) unresolved.set(target, `${call.name} failed on ${target}: ${clip(result.content, 160)}`);
          } else {
            for (const target of targets) {
              unresolved.delete(target);
              if (!state.editedFiles.includes(target)) state.editedFiles.push(target);
            }
            state.editsSinceValidation += 1;
            state.validationPassed = false;
          }
        } else if (call.name === 'read_file') {
          for (const target of pathsOfCall(call.name, call.input)) {
            const at = state.readFiles.indexOf(target);
            if (at >= 0) state.readFiles.splice(at, 1);
            state.readFiles.push(target);
          }
        } else if (call.name === 'run_command' || call.name === 'run_validation_matrix') {
          const command = typeof call.input.command === 'string' ? call.input.command : call.name;
          const ok = !result.isError;
          state.commands.push({ command: clip(command, 140), ok, note: clip(lastLine(result.content), 140) });
          if (ok && (call.name === 'run_validation_matrix' || isValidationCommand(command))) {
            state.validationPassed = true;
            state.editsSinceValidation = 0;
          }
          if (!ok) unresolved.set(`cmd:${command}`, `\`${clip(command, 100)}\` failed: ${clip(lastLine(result.content), 160)}`);
          else unresolved.delete(`cmd:${command}`);
        }
      }
    }
  }
  state.openErrors = [...unresolved.values()].slice(-5);
  state.rejections = state.rejections.slice(-8);
  state.commands = state.commands.slice(-8);
  state.readFiles = state.readFiles.slice(-15);
  state.userMessages = state.userMessages.length > 8 ? [...state.userMessages.slice(0, 2), ...state.userMessages.slice(-6)] : state.userMessages;
  return state;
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
    input.failingCommands?.length ? `Failing commands: ${input.failingCommands.join('; ')}` : 'Failing commands: none.',
    input.blockers?.length ? `Blockers: ${input.blockers.join('; ')}` : 'Blockers: none.',
  ];
  const work = input.workState;
  if (work) {
    lines.push(work.editedFiles.length ? `Edited so far: ${work.editedFiles.join(', ')}` : 'Edited so far: nothing yet.');
    lines.push(
      work.editedFiles.length
        ? work.validationPassed
          ? 'Verification: a check passed after the last edit.'
          : `Verification: NOT yet verified: ${work.editsSinceValidation} edit(s) since the last passing test/typecheck/lint/build. Run one before attempt_completion.`
        : 'Verification: no edits yet.',
    );
    if (work.commands.length) lines.push(`Recent commands:\n${work.commands.map((c) => `- [${c.ok ? 'ok' : 'FAILED'}] ${c.command}${c.note ? ` → ${c.note}` : ''}`).join('\n')}`);
    if (work.rejections.length) lines.push(`Declined by the user (do not retry unless they ask): ${work.rejections.join('; ')}`);
    if (work.openErrors.length) lines.push(`Unresolved problems:\n${work.openErrors.map((e) => `- ${e}`).join('\n')}`);
    if (work.readFiles.length) lines.push(`Recently read: ${work.readFiles.join(', ')}`);
    if (work.userMessages.length) lines.push(`User messages since the brief (verbatim, clipped):\n${work.userMessages.map((m) => `- ${m}`).join('\n')}`);
    if (work.lastNote) lines.push(`Where you left off (your last note): ${work.lastNote}`);
  }
  return lines.join('\n');
}

/** Longest slice of the seed brief that survives a summary compaction. */
const SEED_BRIEF_CHARS = 8_000;

/**
 * Compact a thread. Root Cause vs Logic (H13): the kept tail was `slice(-6)`, which could begin
 * with a tool message whose assistant tool_calls had been cut; OpenAI and Anthropic reject that
 * history with a 400. The cut now moves back to the owning assistant turn, and the original task
 * brief is kept (clipped) so the model does not lose the request it is working on.
 */
export function applyLayeredCompact(messages: ChatMessage[], summary?: string, opaque?: string, opts: { keepTail?: number } = {}): CompactResult {
  if (messages.length < 8) return { messages, layer: 'none', flushed: false };
  const wiped = wipeOldToolResults(messages);
  if (!summary && !opaque) return { messages: wiped, layer: 'wipe', flushed: true };
  let start = Math.max(1, wiped.length - (opts.keepTail ?? 6));
  while (start > 1 && wiped[start]?.role === 'tool') start -= 1;
  const kept = wiped.slice(start);
  const seedIndex = wiped.findIndex((message, index) => index > 0 && index < start && message.role === 'user');
  const seed = seedIndex > 0 ? wiped[seedIndex] : undefined;
  const seedBrief = seed
    ? {
        role: 'user' as const,
        content:
          seed.content.length > SEED_BRIEF_CHARS
            ? `${seed.content.slice(0, SEED_BRIEF_CHARS)}\n[original brief clipped at compaction; re-read files on demand]`
            : seed.content,
      }
    : undefined;
  return {
    layer: 'summary',
    flushed: true,
    messages: [
      wiped[0],
      seedBrief,
      opaque ? { role: 'user' as const, content: `Opaque compact: ${opaque}` } : undefined,
      summary ? { role: 'user' as const, content: summary } : undefined,
      ...kept.filter((message) => message.role !== 'system'),
    ].filter((message): message is ChatMessage => Boolean(message)),
  };
}

/** Rough token estimate for a thread (4 chars per token, tool payloads included). */
export function estimateThreadTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const message of messages) {
    chars += message.content.length;
    for (const result of message.toolResults ?? []) chars += result.content.length;
    for (const call of message.toolCalls ?? []) chars += call.name.length + JSON.stringify(call.input ?? {}).length;
  }
  return Math.ceil(chars / 4);
}

/** Token level that triggers a summary compaction; old tool output is wiped from 60% of it. */
export function compactThresholdTokens(env: Record<string, string | undefined> = process.env, model?: string): number {
  const raw = Number(env.CODE_SPACE_COMPACT_TOKENS);
  if (Number.isFinite(raw) && raw >= 8_000) return raw;
  // A fixed 100k overflowed small-window models long before compaction fired. Stay at 100k for large
  // windows (long contexts degrade anyway) and fit 70% of the window, less the reply reserve, for small ones.
  if (!model) return 100_000;
  const window = contextWindowForModel(model, env);
  return Math.max(8_000, Math.min(100_000, Math.floor(window * 0.7) - 4_096));
}

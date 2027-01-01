import { contextNoticeLine, trimLineDue } from '@/lib/code-space/contextNotice';
import type { MissionView } from '@/lib/code-space/runtime/goalStore';
import { sanitiseFollowUps } from '@/lib/code-space/followUps';
import { describeToolCall, INTERNAL_STEPS, SHOWN_ELSEWHERE } from '@/components/code-space/agentTimeline';
import { countChanges } from '@/lib/code-space/lineDiff';
import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import type { AgentEvent } from '@/lib/code-space/runtime/events';
import { MCP_APPROVAL_TOOL } from '@/lib/code-space/approvalKinds';
import { agentMessageText } from '@/lib/code-space/agent/displaySanitizer';
import { splitAttached } from './attachmentLimits';
import type { FeedItem, FeedStep, GoalProgress, PlanStep } from './types';

/** A goal as a phone shows it: its progress, and the time it waited on the model (not counted). */
type GoalShown = GoalProgress & { outageMs?: number };

/**
 * A run as a phone reads it. A run's stored events can be megabytes; a phone wants what was said, what was done and what
 * came of it. Each event changes at most a few items, and only those are sent, so a live run costs little data.
 */

const DETAIL_CHARS = 1_600;
const ITEMS_KEPT = 200;
const STEPS_KEPT = 60;
/** The end of a running command's output, shown under its step: the last lines, and no more than this many characters. */
const TAIL_LINES = 12;
const TAIL_CHARS = 4_000;
/** Output can come in very fast. The step is re-sent at most this often while it runs. */
const TAIL_EVERY_MS = 1_000;
const clip = (text: string, most = DETAIL_CHARS) => (text.length > most ? `${text.slice(0, most).trimEnd()}\n…` : text);
const bare = (text: string) => text.replace(/\s+/g, '');
const words = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

/** The agent's own bookkeeping. It says nothing about the work to someone following along. */
const BOOKKEEPING = new Set(['declare_work', 'mark_requirement', 'tool_search', 'load_tools', 'record_decision', 'mission', 'record_verdict', 'report_findings']);

type Event = Pick<AgentEvent, 'type' | 'payload' | 'createdAt'> & { sequence?: number };

/** What the person said to begin a run: their answers when it went on from questions, and otherwise their request. */
export function openingOf(run: { request?: string; said?: string; startedAt: number }): { text: string; at: number } | undefined {
  const text = run.said ?? run.request;
  return text ? { text, at: run.startedAt } : undefined;
}

export class RunFeed {
  readonly items: FeedItem[] = [];
  readonly plan: PlanStep[] = [];
  private changed = new Set<FeedItem>();
  private planChanged = false;
  private goal: GoalShown | undefined;
  private goalChanged = false;
  private made = 0;
  /** The final answer, which arrives in pieces. */
  private answer = '';
  /** The agent's message that is still being written. */
  private message: FeedItem | null = null;
  private steps: FeedItem | null = null;
  /** The last line of each warning, so a wait that is announced again and again stays one line. */
  private readonly warned = new Map<string, FeedItem>();
  private readonly calls = new Map<string, { item: FeedItem; step: FeedStep; name: string; input: unknown; at: number; tail: string; shown: number }>();
  last = 0;

  constructor(request?: { text: string; at: number }) {
    if (request?.text) this.heard(request.text, request.at);
  }

  /** What the person wrote, with what they sent beside it. */
  private heard(message: string, at: number, note?: string): void {
    const { text, files } = splitAttached(message);
    this.push({ kind: 'you', text, at, ...(files.length ? { files } : {}), ...(note ? { note } : {}) });
  }

  /** The last reply the agent wrote: where a finished reply's suggestions and mark go. */
  private lastReply(): FeedItem | undefined {
    return [...this.items].reverse().find((item) => item.kind === 'agent');
  }

  private followUpsOf(input: unknown): void {
    const reply = this.lastReply();
    const followUps = sanitiseFollowUps(input);
    if (!reply || !followUps.length) return;
    reply.followUps = followUps;
    this.changed.add(reply);
  }

  private markLast(payload: Record<string, unknown>): void {
    const reply = this.lastReply();
    const rating = payload.rating === 'good' || payload.rating === 'bad' ? payload.rating : null;
    if (!reply) return;
    if (!rating) {
      delete reply.mark;
    } else {
      const reason = words(payload.reason);
      reply.mark = { rating, ...(rating === 'bad' && reason ? { reason } : {}) };
    }
    this.changed.add(reply);
  }

  /** What has changed since this was last asked. */
  take(): { items: FeedItem[]; plan?: PlanStep[]; goal?: GoalShown } {
    const items = this.items.filter((item) => this.changed.has(item));
    const plan = this.planChanged ? [...this.plan] : undefined;
    this.changed = new Set();
    this.planChanged = false;
    const goal = this.goalChanged ? this.goal : undefined;
    this.goalChanged = false;
    return { items, ...(plan ? { plan } : {}), ...(goal ? { goal } : {}) };
  }

  /** When the last shortened-output line was shown: one such line at most each ten minutes. */
  private trimmedAt?: number;

  add(event: Event): void {
    if (event.sequence !== undefined) {
      if (event.sequence <= this.last) return;
      this.last = event.sequence;
    }
    const at = event.createdAt;
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    switch (event.type) {
      case 'page.event': return this.page(payload as unknown as AgentSSEEvent, at);
      case 'message.assistant.delta': return this.say((this.answer += String(payload.text ?? '')), at);
      case 'message.assistant.completed':
        this.answer = '';
        return this.say(words(payload.content), at);
      case 'user.steering': {
        for (const message of Array.isArray(payload.messages) ? payload.messages : []) if (words(message?.text)) this.heard(words(message.text), at, words(message?.note) || undefined);
        return;
      }
      case 'user.steering.undelivered': return void this.push({ kind: 'note', tone: 'wait', text: 'The work ended before it read your last message. Send it again to go on.', at });
      case 'tool.approval.required':
        // The run goes on without the server, and a new one is accepted on the Mac only: there is nothing to tap here.
        if (payload.tool === MCP_APPROVAL_TOOL) return void this.push({ kind: 'note', tone: 'wait', text: `The tool server “${words((payload.input as { server?: unknown } | undefined)?.server).slice(0, 80)}” is not used until you approve it on your Mac, in Code, under Tool servers.`, at });
        return typeof payload.toolCallId === 'string' ? void this.push({ kind: 'note', tone: 'wait', text: 'It asked for your approval.', at }) : undefined;
      case 'tool.approved': return void this.push({ kind: 'note', tone: 'good', text: 'Approved.', at });
      case 'tool.rejected': return void this.push({ kind: 'note', text: words(payload.reason) || 'Declined.', at });
      case 'tool.approval.timeout': return void this.push({ kind: 'note', text: 'Nobody answered in time, so it was declined.', at });
      case 'goal.updated': return this.aim(payload, at);
      case 'terminal.output': return this.output(payload, at);
      case 'run.completed':
        this.followUpsOf(payload.followUps);
        return this.end(payload, at);
      case 'reply.feedback': return this.markLast(payload);
      case 'context.trimmed':
      case 'context.compacted': {
        // The quiet line for a shortened conversation, at most one shortened-output line each ten minutes (contextNotice.ts).
        const line = contextNoticeLine(event.type, payload);
        if (!line) return;
        if (event.type === 'context.trimmed') {
          if (!trimLineDue(this.trimmedAt, at)) return;
          this.trimmedAt = at;
        }
        return void this.push({ kind: 'note', text: line, at });
      }
      case 'run.failed': return void this.push({ kind: 'end', tone: 'bad', text: 'The work failed.', detail: clip(words(payload.message)), at });
      case 'run.cancelled': return void this.push({ kind: 'end', text: 'The work was stopped.', at });
      case 'browser.screenshot.created': {
        const artifact = payload.artifact as { artifactId?: unknown } | undefined;
        const id = typeof artifact?.artifactId === 'string' ? artifact.artifactId : '';
        if (!id) return;
        return void this.push({ kind: 'note', text: words(payload.title) || 'A picture', shot: id, at });
      }
    }
  }

  private aim(payload: Record<string, unknown>, at: number): void {
    if (!words(payload.condition) || typeof payload.maxMs !== 'number') return;
    const check = payload.lastCheck as { met?: boolean; reason?: string } | undefined;
    const checks = typeof payload.checkCount === 'number' ? payload.checkCount : 0;
    const looked = checks > (this.goal?.checks ?? 0);
    this.goal = { condition: words(payload.condition), status: words(payload.status), note: words(payload.note) || undefined, maxMs: payload.maxMs, usedMs: typeof payload.usedMs === 'number' ? payload.usedMs : 0, outageMs: typeof payload.outageMs === 'number' ? payload.outageMs : 0, checks, lastReason: words(check?.reason) || undefined, ...(payload.mission && typeof payload.mission === 'object' ? { mission: payload.mission as MissionView } : {}), at };
    this.goalChanged = true;
    if (payload.status === 'met') this.push({ kind: 'note', tone: 'good', text: 'The goal is met.', at });
    else if (looked && check?.reason) this.push({ kind: 'note', tone: 'wait', text: 'Checked: the goal is not met yet, so it goes on.', detail: clip(check.reason), at });
  }

  private end(payload: Record<string, unknown>, at: number): void {
    const [text, tone] =
      payload.status === 'cancelled' ? (['The work was stopped.', 'plain'] as const)
      : payload.phase === 'awaiting_clarification' ? (['It has a question for you.', 'wait'] as const)
      : payload.status === 'awaiting_review' ? (['Its changes are ready for you to review.', 'wait'] as const)
      : payload.status === 'verified' ? (['Finished and checked.', 'good'] as const)
      : (['Finished, but some of it needs a look. See the last message.', 'wait'] as const);
    this.push({ kind: 'end', text, tone, at });
  }

  private page(event: AgentSSEEvent, at: number): void {
    switch (event.type) {
      case 'text_delta': return this.say(event.delta, at);
      case 'tool_start': return this.start(event, at);
      case 'tool_result': return this.finish(event);
      // What holds the work up or changed about it (no model to be had, a tool server that failed): silence looks like a stuck run.
      case 'agent_status': {
        const { id, title, detail, status } = event.status;
        if (status !== 'warning' || !title) return;
        const before = this.warned.get(id);
        if (before && this.items.at(-1) === before) {
          before.text = title;
          before.at = at;
          return void this.changed.add(before);
        }
        return void this.warned.set(id, this.push({ kind: 'note', tone: 'wait', text: title, ...(detail ? { detail: clip(detail) } : {}), at }));
      }
      case 'patch_history': {
        const { patch } = event;
        if (patch.status !== 'applied') return;
        const before = this.items.at(-1);
        // Edits to one file in a row are one line, with their sum.
        if (before?.kind === 'file' && before.text === patch.filePath) {
          before.added = (before.added ?? 0) + (patch.added ?? 0);
          before.removed = (before.removed ?? 0) + (patch.removed ?? 0);
          before.detail = clip(`${before.detail ?? ''}\n${patch.diff ?? ''}`, 4_000);
          return void this.changed.add(before);
        }
        const count = patch.added === undefined ? countChanges(patch.diff ?? '') : null;
        return void this.push({ kind: 'file', text: patch.filePath, added: patch.added ?? count?.additions, removed: patch.removed ?? count?.deletions, detail: clip(patch.diff ?? '', 4_000), at });
      }
      case 'validation_result':
        return void this.push({ kind: 'check', text: event.command, tone: event.status === 'passed' ? 'good' : event.status === 'failed' ? 'bad' : 'plain', detail: clip(event.output.length > DETAIL_CHARS ? `…\n${event.output.slice(-DETAIL_CHARS)}` : event.output, DETAIL_CHARS + 4), at });
      case 'todo_created': {
        const { id, text, done } = event.todo;
        const known = this.plan.find((step) => step.id === id);
        if (known) Object.assign(known, { text, done });
        else this.plan.push({ id, text, done });
        this.planChanged = true;
        return;
      }
      case 'todo_updated': {
        const step = this.plan.find((item) => item.id === event.todoId);
        if (step) step.done = event.done;
        this.planChanged = true;
      }
    }
  }

  /** The whole of what the agent has said in this message so far. The same message growing stays one item. */
  private say(text: string, at: number): void {
    const said = agentMessageText(text);
    if (!said) return;
    const open = this.message;
    // The same answer can come twice with other blank lines between its blocks (one more before a code block, 30 December 2026).
    // Compared letter for letter it was shown twice, so spaces and line breaks are left out of the comparison.
    const [now, before] = [bare(said), open ? bare(open.text) : ''];
    if (open && (now.startsWith(before) || before.startsWith(now))) {
      if (now.length > before.length) {
        open.text = said;
        this.changed.add(open);
      }
    } else this.message = this.push({ kind: 'agent', text: said, at });
  }

  private start(event: { toolCallId: string; tool: string; input: unknown }, at: number): void {
    if (INTERNAL_STEPS.has(event.tool) || BOOKKEEPING.has(event.tool) || SHOWN_ELSEWHERE.has(event.tool) || this.calls.has(event.toolCallId)) return;
    if (this.items.at(-1) !== this.steps || !this.steps || this.steps.steps!.length >= STEPS_KEPT) this.steps = this.push({ kind: 'steps', text: '', steps: [], at });
    const item = this.steps!;
    const line = describeToolCall({ id: event.toolCallId, name: event.tool, input: event.input, status: 'running', createdAt: at } as never);
    const step: FeedStep = { id: event.toolCallId, label: line.label, state: 'running' };
    item.steps!.push(step);
    item.text = line.label;
    this.calls.set(event.toolCallId, { item, step, name: event.tool, input: event.input, at, tail: '', shown: 0 });
    this.changed.add(item);
  }

  /** What a running command has printed so far, its last lines only. Shown under its step, which is in the list already. */
  private output(payload: Record<string, unknown>, at: number): void {
    const call = typeof payload.toolCallId === 'string' ? this.calls.get(payload.toolCallId) : undefined;
    if (!call || typeof payload.chunk !== 'string') return;
    call.tail = (call.tail + payload.chunk).slice(-TAIL_CHARS * 2);
    if (at - call.shown < TAIL_EVERY_MS) return;
    const lines = call.tail.split('\n').filter((line) => line.trim()).slice(-TAIL_LINES).join('\n');
    if (!lines) return;
    call.shown = at;
    call.step.detail = clip(lines, TAIL_CHARS);
    this.changed.add(call.item);
  }

  private finish(event: { toolCallId: string; output: unknown; error?: string; undo?: FeedStep['undo'] }): void {
    const call = this.calls.get(event.toolCallId);
    if (!call) return;
    call.step.state = event.error ? 'failed' : 'done';
    if (event.undo) call.step.undo = event.undo;
    const line = describeToolCall({ id: event.toolCallId, name: call.name, input: call.input, output: event.output, error: event.error, status: event.error ? 'error' : 'success', createdAt: call.at } as never);
    if (line.detail) call.step.detail = clip(line.detail);
    this.changed.add(call.item);
    this.calls.delete(event.toolCallId);
  }

  private push(item: Omit<FeedItem, 'id'>): FeedItem {
    const made: FeedItem = { ...item, id: `i${++this.made}` };
    if (item.kind !== 'agent') this.message = null;
    this.items.push(made);
    this.changed.add(made);
    if (this.items.length > ITEMS_KEPT) this.items.shift();
    return made;
  }
}

/** What the export says for a message: the person's words, and any note sent with them, so it reads as it was sent. */
export function exportedText(item: Pick<FeedItem, 'text' | 'note'>): string {
  return item.note ? `${item.text}\n\n*Note for the agent: ${item.note.replace(/\*/g, '')}*` : item.text;
}


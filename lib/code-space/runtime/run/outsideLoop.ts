import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ProjectPaths } from './projectPaths';
import type { ToolImage } from '@/lib/agent/providers/types';
import type { CodeSpaceClarifyingQuestion } from '@/lib/code-space/core';
import { hashName } from '@/lib/analytics/import/sources';
import { noteOwnSession } from '@/lib/analytics/import/store';
import { recordUsage } from '@/lib/analytics/ledger';
import { goOnPastBudget, holdForBudget, isPastBudget, overBudget, scheduleBudgetCheck } from '@/lib/analytics/budgets';
import { formatTokens } from '@/lib/analytics/format';
import type { BudgetUse } from '@/lib/analytics/types';
import { todoList, type OutsideAgent, type OutsideAsk, type OutsideSession, type OutsideSignal, type OutsideTurn } from '@/lib/agents/outside/types';
import { isRecognisedCheckCommand, ranNoTests } from '../checkCommands';
import { checksIn } from '../commandProof';
import { CodeAgentLoop, type CodeAgentLoopOptions, type CodeAgentLoopResult } from '../codeAgentLoop';
import { takeFinishRequest } from '../finishRequest';
import { isFullAccess } from '../fullAccess';
import { clip } from '../goalEvidence';
import { recordShellChanges, snapshotBeforeShell, type ShellSnapshot } from '../shellChanges';
import { drainSteerQueue, onMessageArrival, takeUrgentSteer, type SteerMessage } from '../steerQueue';
import { noteShownText } from '../streamedText';
import type { CodeAgentContext, ToolExecutionResult } from '../tools/context';
import { personWrote, ToolExecutor } from '../toolExecutor';
import { personsWords } from '@/lib/code-space/clarificationAnswers';

/**
 * A run whose work is done by another agent on this Mac. It stands where Codoptic's own model loop does and nothing else changes: the
 * copy of the project, the record of what changed, the project's checks, the independent tester, the goal's judge, the review and undo
 * all look at what is in the folder, whoever wrote it.
 */

export interface OutsideStart {
  agent: OutsideAgent;
  model?: string;
  effort?: 'low' | 'medium' | 'high';
  /** Its conversation from an earlier message of this session. */
  resume?: string;
  /** What was said in this session that this agent has not seen. */
  missed?: string;
  /** Keeps the name of its conversation. Called when it is known and after each turn. */
  /** Where the conversation goes on, and whether this run's message has reached it. */
  keep: (conversation: string, heard: boolean) => Promise<void>;
}

const BRIEF = `You work in this folder for Codoptic, an app that runs coding agents for a person. The person reads what you write as you work.
- Do the whole of what is asked, and check it by running the project's own tests or the thing itself before you end.
- When your turn ends, Codoptic runs the project's checks on what you changed and may write to you about what is missing. Its notes can name tools you do not have: attempt_completion means end your turn with a short account of what you did and what you ran; ask_clarifying_questions means ask the person.
- Commit, push or publish only when the person asks for it.`;

const RESULT_CHARS = 8_000;
/** How often what is on disk is looked at while it works, so the list of changes is not empty until the end. */
const LOOK_EVERY_MS = 3_000;

const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const first = (input: Record<string, unknown>, ...names: string[]): string => names.map((name) => text(input[name])).find(Boolean) ?? '';
const EDITS = new Set(['edit_file', 'create_files']);

/** An outside tool call in the words Codoptic's own calls use, so its line, its proof and its place in the checks are the same. */
export function asOwnCall(tool: string, input: Record<string, unknown>, root: string): { name: string; input: Record<string, unknown> } {
  const name = tool.replace(/[_\s-]/g, '').toLowerCase();
  const command = first(input, 'command', 'CommandLine', 'cmd');
  const local = (file: string) => (file && path.isAbsolute(file) ? (path.relative(root, file).startsWith('..') ? file : path.relative(root, file) || '.') : file);
  const file = local(first(input, 'file_path', 'path', 'Path', 'filePath', 'AbsolutePath', 'notebook_path'));
  if (command && /^(bash|shell|runcommand|exec|terminal|commandexecution)$/.test(name)) return { name: 'run_command', input: { command, ...(text(input.description) ? { description: input.description } : {}) } };
  if (Array.isArray(input.paths)) return { name: 'edit_file', input: { edits: input.paths.map((item) => ({ path: local(text(item)) })) } };
  // Antigravity names the file and says nothing of what it wrote. An empty before and after would show a change that was not made.
  const wrote = ['content', 'CodeContent', 'old_string', 'oldString', 'new_string', 'newString'].some((key) => typeof input[key] === 'string');
  if (file && !wrote && /^(write|writefile|createfile|writetofile|edit|multiedit|patch|editfile|replacefilecontent|multireplacefilecontent|notebookedit|strreplace|applypatch)$/.test(name)) return { name: 'edit_file', input: { edits: [{ path: file }] } };
  if (file && /^(write|writefile|createfile|writetofile)$/.test(name)) return { name: 'create_files', input: { files: [{ path: file, content: first(input, 'content', 'CodeContent') }] } };
  if (file && /^(edit|multiedit|patch|editfile|replacefilecontent|multireplacefilecontent|notebookedit|strreplace|applypatch)$/.test(name)) return { name: 'edit_file', input: { edits: [{ path: file, search: first(input, 'old_string', 'oldString'), replace: first(input, 'new_string', 'newString') }] } };
  if (file && /^(read|readfile|viewfile|view)$/.test(name)) return { name: 'read_file', input: { path: file } };
  const pattern = first(input, 'pattern', 'query', 'Query');
  if (pattern && /^(grep|grepsearch|search|codesearch|searchfiles)$/.test(name)) return { name: 'search_text', input: { query: pattern, ...(file ? { glob: file } : {}) } };
  if (pattern && /^(glob|findbyname|find)$/.test(name)) return { name: 'glob', input: { pattern } };
  if (/^(ls|list|listdir|listfiles)$/.test(name)) return { name: 'list_files', input: { path: file || '.' } };
  if (pattern && /^(websearch|searchweb)$/.test(name)) return { name: 'web_search', input: { query: pattern } };
  if (/^(task|agent)$/.test(name)) return { name: 'spawn_subagent', input: { task: first(input, 'description', 'prompt') } };
  return { name: tool, input };
}

export class OutsideLoop extends CodeAgentLoop {
  /** What it has not been told yet. */
  private outbox: string[] = [];
  private session: OutsideSession | null = null;
  private conversation: string | undefined;
  private briefed = false;
  private renew = false;
  private failing = '';
  private spokenTo = false;
  /** It has taken in what this run told it, so a later failure does not lose the message. */
  private heard = false;
  /** The model it says it answers with: a limit is counted against that name, and the person may have chosen none. */
  private answersWith: string | undefined;
  private pictures: string[] = [];
  /** Events reach the page, and calls the record, in the order they came. */
  private line: Promise<void> = Promise.resolve();
  private onSignal: (signal: OutsideSignal) => void = () => undefined;

  constructor(private readonly tools: ToolExecutor, private readonly start: OutsideStart) {
    super(tools);
    this.conversation = start.resume;
  }

  // Codoptic's own first message holds files and rules for a model that has read nothing. This agent reads the project itself.
  override seed(_systemPrompt: string, userPrompt: string, rawRequest?: string): void {
    super.seed(`${this.start.agent.name} worked in this conversation.`, rawRequest ?? userPrompt);
    this.outbox = [rawRequest ?? userPrompt];
  }

  override appendUserMessage(content: string): void {
    super.appendUserMessage(content);
    this.outbox.push(content);
  }

  override appendNote(content: string): void {
    super.appendNote(content);
    this.outbox.push(content);
  }

  override attachUserImages(images: ToolImage[]): void {
    super.attachUserImages(images);
    this.pictures = images.map((image) => `${image.mediaType} ${image.data}`);
  }

  override async run(ctx: CodeAgentContext, opts: CodeAgentLoopOptions): Promise<CodeAgentLoopResult> {
    return this.work(ctx, opts);
  }

  override async continueWith(feedback: string, ctx: CodeAgentContext, opts: CodeAgentLoopOptions): Promise<CodeAgentLoopResult> {
    this.messages.push({ role: 'user', harness: 'note', content: feedback });
    this.outbox.push(feedback);
    return this.work(ctx, opts);
  }

  override startAfresh(): void {
    this.renew = true;
  }

  override failingTests(): string {
    return this.failing ? `the last test run (\`${this.failing.slice(0, 300)}\`) still fails` : '';
  }

  /** Ends the program. Its conversation stays with it, for the next message. */
  async close(): Promise<void> {
    const { session } = this;
    this.session = null;
    await session?.close().catch(() => undefined);
  }

  private stopped(reason: CodeAgentLoopResult['stopReason'], summary: string): CodeAgentLoopResult {
    return { completed: false, success: false, summary, stopReason: reason };
  }

  private async work(ctx: CodeAgentContext, opts: CodeAgentLoopOptions): Promise<CodeAgentLoopResult> {
    const { agent } = this.start;
    const holder = ctx.sessionId ?? ctx.runId;
    if (!this.spokenTo && !ctx.goesOnByItself) goOnPastBudget(holder);
    this.spokenTo = true;
    let last = '';
    for (;;) {
      if (opts.signal?.aborted) return this.stopped('aborted', 'Run stopped.');
      const steered = drainSteerQueue(ctx.runId);
      personWrote(ctx, personsWords(steered.map((item) => item.text)));
      if (steered.length) await this.hear(ctx, steered);
      if (!this.outbox.length) {
        if (takeFinishRequest(ctx.runId)) return this.stopped('user_finish', last || 'Stopped after its step, as you asked.');
        return { completed: true, success: true, summary: last || `${agent.name} finished.`, stopReason: 'completed' };
      }
      const reached = this.reached(holder);
      if (reached) return this.budgetStop(holder, reached);
      opts.onTurn?.();
      const said = this.outbox;
      const turn = await this.turn(ctx, opts, holder);
      if (turn.used) return this.budgetStop(holder, turn.used);
      if (turn.questions) {
        ctx.planClarification = { questions: turn.questions };
        return this.stopped('awaiting_user', 'It asked a question.');
      }
      if (opts.signal?.aborted) return this.stopped('aborted', 'Run stopped.');
      if (turn.end === 'failed') {
        if (turn.cause === 'outage') {
          // Told again once its provider answers. The status is what the run's own waiting looks for.
          this.outbox = [...said, ...this.outbox];
          throw Object.assign(new Error(turn.text), { status: 503 });
        }
        if (turn.cause === 'allowance_used') return this.stopped('budget_used', `${agent.name} has used up its allowance. ${turn.text}`);
        if (turn.cause === 'signed_out') return this.stopped('provider_end', `${agent.name} is not signed in. Sign in with \`${(await agent.status().catch(() => null))?.signInCommand ?? agent.name}\` in a terminal, then send your message again.`);
        return this.stopped('provider_end', turn.text || `${agent.name} stopped before it had finished.`);
      }
      last = turn.text;
    }
  }

  private reached(holder: string): BudgetUse | null {
    const use = overBudget({ agent: this.start.agent.id, model: this.answersWith ?? this.start.model });
    return use && !isPastBudget(holder, use) ? use : null;
  }

  private budgetStop(holder: string, use: BudgetUse): CodeAgentLoopResult {
    holdForBudget(holder, use);
    const who = use.about === 'model' ? `The model ${use.of}` : this.start.agent.name;
    return this.stopped('budget_used', `${who} has used ${formatTokens(use.used)} tokens of its ${use.span} limit of ${formatTokens(use.limit)}. It starts again ${new Date(use.resetsAt).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })}. Send a message to go on past this limit until then.`);
  }

  private async hear(ctx: CodeAgentContext, messages: SteerMessage[]): Promise<void> {
    await ctx.emitRuntime('user.steering', { messages });
    for (const message of messages) {
      this.messages.push({ role: 'user', content: message.text });
      this.outbox.push(message.text);
    }
  }

  private async open(ctx: CodeAgentContext, signal?: AbortSignal): Promise<OutsideSession> {
    if (this.renew) {
      this.renew = false;
      await this.close();
      this.conversation = undefined;
      this.briefed = false;
      this.start.missed = undefined;
      const changed = Array.from(ctx.ledger.keys());
      this.outbox.unshift(`You start afresh on work that got stuck. What the person asked:\n\n${ctx.userRequest ?? ''}${changed.length ? `\n\nChanged so far, all of it on disk: ${changed.slice(0, 60).join(', ')}` : ''}`);
    }
    return (this.session ??= await this.start.agent.open({
      cwd: ctx.root,
      access: isFullAccess() || ctx.autonomy === 'full_access_local' ? 'full' : 'guarded',
      ...(this.start.model ? { model: this.start.model } : {}),
      ...(this.start.effort ? { effort: this.start.effort } : {}),
      ...(this.conversation ? { resume: this.conversation } : {}),
      ...(ctx.autonomy === 'suggest_only' ? { readOnly: true } : {}),
      signal,
      onSignal: (event) => this.onSignal(event),
    }));
  }

  private async turn(ctx: CodeAgentContext, opts: CodeAgentLoopOptions, holder: string): Promise<OutsideTurn & { used?: BudgetUse; questions?: CodeSpaceClarifyingQuestion[] }> {
    const { agent, model } = this.start;
    let used: BudgetUse | undefined;
    let questions: CodeSpaceClarifyingQuestion[] | undefined;
    let words = '';
    let calls: string[] = [];
    let repliedAt = Date.now();
    let lookedAt = 0;
    let before: ShellSnapshot | null = null;
    const open = new Map<string, { name: string; input: Record<string, unknown>; at: number; words: string }>();
    const later = (work: () => Promise<void>) => {
      this.line = this.line.then(work).catch((error: unknown) => console.error('[outside agent]', error instanceof Error ? error.message : error));
    };
    const look = async () => {
      if (before) await recordShellChanges(ctx, before);
      lookedAt = Date.now();
    };
    const paths = new ProjectPaths(ctx.root);
    const show = (delta: string, newMessage?: boolean) => {
      if (delta) later(async () => void (await ctx.emit({ type: 'text_delta', delta, newMessage: newMessage || undefined })));
    };
    let begins = false;
    let began = false;
    this.onSignal = (event) => {
      began ||= event.type === 'text' || event.type === 'tool_start';
      if (event.type !== 'text' && event.type !== 'reasoning' && event.type !== 'usage' && event.type !== 'allowance') show(paths.rest());
      if (event.type === 'session') {
        this.conversation = event.id;
        // Analytics reads this agent's own log too: the session is noted so a run is not counted twice.
        noteOwnSession(agent.id, hashName(event.id));
        later(() => this.start.keep(event.id, this.heard));
      } else if (event.type === 'text') {
        if (event.newMessage) {
          show(paths.rest());
          begins = true;
        }
        const delta = paths.push(event.text);
        words = event.newMessage ? delta : words + delta;
        show(delta, begins);
        if (delta) begins = false;
      } else if (event.type === 'reasoning') {
        later(async () => void (await ctx.emit({ type: 'agent_reasoning_delta', delta: event.text })));
      } else if (event.type === 'todos') {
        later(() => this.plan(ctx, event.items));
      } else if (event.type === 'tool_start') {
        const call = asOwnCall(event.tool, event.input, ctx.root);
        // A step that only writes the task list is shown by the list itself, not as a step of its own.
        if (call.name === 'todo_write') return;
        open.set(event.id, { ...call, at: Date.now(), words });
        words = '';
        calls.push(call.name);
        later(async () => {
          await ctx.emit({ type: 'tool_start', toolCallId: event.id, tool: call.name, input: call.input });
          await ctx.emitRuntime('tool.started', { tool: call.name, input: call.input });
        });
      } else if (event.type === 'tool_end') {
        const call = open.get(event.id);
        if (!call) return;
        open.delete(event.id);
        const took = Date.now() - call.at;
        later(async () => {
          if (Date.now() - lookedAt >= LOOK_EVERY_MS || EDITS.has(call.name)) await look();
          await this.finished(ctx, event.id, call, { content: clip(event.output, RESULT_CHARS), isError: event.failed }, took);
        });
      } else if (event.type === 'usage') {
        const { usage } = event;
        this.answersWith = usage.model ?? this.answersWith;
        // A plan is not paid by the token, so no cost is kept for it.
        recordUsage({ at: Date.now(), kind: 'chat', agent: agent.id, provider: 'plan', model: usage.model ?? model ?? 'unknown', project: path.basename(ctx.mainRoot ?? ctx.root), runId: ctx.runId, sessionId: ctx.sessionId, inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0, cachedTokens: usage.cachedTokens, ms: Date.now() - repliedAt, tools: calls });
        scheduleBudgetCheck();
        calls = [];
        repliedAt = Date.now();
        // Its replies follow each other inside one turn, so this is the place between two of them.
        used ??= this.reached(holder) ?? undefined;
        if (used) void this.session?.interrupt();
      } else if (event.type === 'allowance') {
        later(async () => (await import('@/lib/agents/outside/allowances')).noteAllowance(agent.id, event.allowance));
      } else if (event.type === 'ask') {
        if (event.ask.kind === 'question') {
          questions ??= asQuestions(ctx.runId, event.ask);
          // The answer comes with the person's next message, which may be days away: the program does not wait for it.
          void this.session?.interrupt();
        } else void this.permit(ctx, event.ask);
      }
    };
    const session = await this.open(ctx, opts.signal);
    before = await snapshotBeforeShell(ctx, { commits: true });
    if (!before && !ctx.noGitTold) {
      ctx.noGitTold = true;
      await ctx.emit({ type: 'agent_status', status: { id: `status:${ctx.runId}:no-git`, title: 'What it changes cannot be listed here.', detail: 'The folder is not in a git repository, or it holds too many changes already.', phase: 'setup', status: 'warning', createdAt: Date.now() } });
    }
    const message = await this.message();
    const stopListening = onMessageArrival(ctx.runId, () => {
      const urgent = takeUrgentSteer(ctx.runId);
      if (!urgent.length) return;
      personWrote(ctx, personsWords(urgent.map((item) => item.text)));
      later(async () => {
        await ctx.emitRuntime('user.steering', { messages: urgent });
        for (const item of urgent) {
          this.messages.push({ role: 'user', content: item.text });
          if (item.mode === 'interrupt') await session.interrupt();
          if (item.mode === 'interrupt' || (await session.steer(item.text).catch(() => 'next' as const)) === 'next') this.outbox.push(item.text);
        }
      });
    });
    let turn: OutsideTurn;
    try {
      turn = await session.send(message);
    } finally {
      stopListening();
      show(paths.rest());
      await this.line;
      await look();
    }
    turn = { ...turn, text: paths.whole(turn.text) };
    if (turn.end !== 'failed' || (began && turn.cause === 'other')) this.heard = true;
    // Stopped to ask, or by a message: it goes on from there, so nothing about it failed.
    if (turn.text.trim() && turn.end !== 'failed') {
      this.messages.push({ role: 'assistant', content: turn.text });
      // The program did not stream it, so it is shown once now.
      if (!words.trim()) await ctx.emit({ type: 'text_delta', delta: turn.text, newMessage: true });
      noteShownText(ctx.emit, turn.text);
    }
    if (this.conversation) await this.start.keep(this.conversation, this.heard).catch(() => undefined);
    // A program that ended its turn has nothing left to say to; the next message starts it again where it was.
    if (turn.end === 'failed') await this.close();
    return { ...turn, ...(used ? { used } : {}), ...(questions?.length ? { questions } : {}) };
  }

  /** Everything it has not been told, as one message. */
  private async message(): Promise<string> {
    const parts = this.outbox;
    this.outbox = [];
    if (!this.briefed && !this.conversation) parts.unshift(BRIEF);
    this.briefed = true;
    if (this.start.missed) parts.splice(Math.max(0, parts.length - 1), 0, `What was said in this conversation before you joined or since you last answered. It is background; the work is in the message after it.\n\n${this.start.missed}`);
    this.start.missed = undefined;
    if (this.pictures.length) {
      const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'codoptic-pictures-'));
      const files = await Promise.all(this.pictures.map(async (picture, index) => {
        const [type = '', data = ''] = picture.split(' ');
        const file = path.join(folder, `picture-${index + 1}.${type.split('/')[1]?.replace('jpeg', 'jpg') ?? 'png'}`);
        await fs.writeFile(file, Buffer.from(data, 'base64'), { mode: 0o600 });
        return file;
      }));
      this.pictures = [];
      parts.push(`The person attached ${files.length === 1 ? 'a picture' : 'pictures'} to this message. Look at ${files.length === 1 ? 'it' : 'them'}: ${files.join(', ')}`);
    }
    return parts.join('\n\n');
  }

  /** The whole list as Codoptic's own todo_write leaves it: the board keeps it, and the page and the phone get the same events. */
  private async plan(ctx: CodeAgentContext, raw: unknown): Promise<void> {
    const items = todoList(raw);
    // A list with an item that does not read is ignored, and the run goes on with the last whole one.
    if (!items || !ctx.todoBoard) return;
    const board = ctx.todoBoard;
    const before = new Map(board.list().map((item) => [item.id, item.done]));
    const written = board.write(items.map((item) => ({ text: item.text, done: item.state === 'done' })));
    // The page ignores a todo_created for an id it already has, so a changed done state is sent on its own too.
    for (const todo of written) await ctx.emit({ type: 'todo_created', todo: { id: todo.id, text: todo.text, done: todo.done } });
    for (const todo of written) if (before.has(todo.id) && before.get(todo.id) !== todo.done) await ctx.emit({ type: 'todo_updated', todoId: todo.id, done: todo.done });
  }

  /** What Codoptic keeps of a finished call: the line, the proof for a goal, and whether a check passed. */
  private async finished(ctx: CodeAgentContext, id: string, call: { name: string; input: Record<string, unknown>; words: string }, result: ToolExecutionResult, ms: number): Promise<void> {
    const command = call.name === 'run_command' ? text(call.input.command) : '';
    if (command) Object.assign(result, { command, exitCode: result.isError ? 1 : 0, ...(result.isError ? { recoverable: true } : {}) });
    this.messages.push({ role: 'assistant', content: call.words, toolCalls: [{ id, name: call.name, input: call.input }] }, { role: 'tool', content: '', toolResults: [{ toolCallId: id, content: result.content, isError: result.isError }] });
    for (const { command: check, exitCode } of command ? checksIn({ line: command, exitCode: result.isError ? 1 : 0, output: result.content }, ctx.root) : []) {
      // Hidden by a later command, with nothing in the output that says it failed: it proves nothing either way.
      if (exitCode === null && !isRecognisedCheckCommand(command)) continue;
      this.failing = exitCode ? check : '';
      if (exitCode) (ctx.failedChecks ??= new Map()).set(check, result.content.slice(-2_000));
      else if (!ranNoTests(result.content)) {
        (ctx.passedChecks ??= []).push(check);
        const failure = ctx.failedChecks?.get(check);
        if (failure !== undefined) (ctx.recoveredChecks ??= new Map()).set(check, failure);
      }
    }
    const items = (call.input.edits ?? call.input.files) as Array<{ path?: string }> | undefined;
    const edited = EDITS.has(call.name) && Array.isArray(items) ? items.map((item) => text(item.path)).filter(Boolean) : [];
    if (ctx.work?.observe(call.name, call.input, result, edited)) void ctx.emit({ type: 'coverage_updated', contract: ctx.work.contract });
    (ctx.goalEvidence ?? ctx.beforeGoal)?.note({ name: call.name, input: call.input }, { content: result.content, isError: result.isError }, ctx.ledger);
    await ctx.emit({ type: 'tool_result', toolCallId: id, tool: call.name, output: result.content, durationMs: ms, error: result.isError && !result.recoverable ? result.content : undefined, recoverable: result.isError && result.recoverable ? true : undefined });
    await ctx.emitRuntime(result.isError && !result.recoverable ? 'tool.failed' : 'tool.completed', { tool: call.name, recoverable: result.recoverable, command: result.command, ...(result.isError ? { error: result.content.slice(0, 300) } : {}) });
  }

  /** A step its own mode does not allow. The person is asked as for a step of Codoptic's own agent, on the Mac or the phone. */
  private async permit(ctx: CodeAgentContext, ask: OutsideAsk): Promise<void> {
    const { agent } = this.start;
    let allow = false;
    let why = '';
    try {
      const refused = await this.tools.parkApproval({ id: `outside-${ctx.runId}-${ask.id}`, name: 'outside_agent_step', input: { agent: agent.name, step: ask.title, ...(ask.detail ? { detail: ask.detail } : {}) } }, ctx, 'outside_agent_step', `${agent.name} asks: ${ask.title}`);
      allow = refused === null;
      why = refused?.content ?? '';
    } catch {
      // The run was stopped while it waited: the answer is no.
    }
    await this.session?.answer(ask.id, { allow, ...(why ? { text: why } : {}) }).catch(() => undefined);
  }
}

/** What it asks, in the shape of Codoptic's own questions, so the Mac, the phone and the alerts show them the same way. */
function asQuestions(runId: string, ask: OutsideAsk): CodeSpaceClarifyingQuestion[] {
  const asked = ask.questions?.length ? ask.questions : [{ question: ask.detail || ask.title, options: (ask.options ?? []).map((label) => ({ label })) }];
  return asked.map((item, index) => ({ ...item, id: `clarify:${runId}:${ask.id}:${index}`, choices: item.options.map((option) => option.label) }));
}

/** The words of a session an agent has not seen, newest kept when they are long. */
export function missedWords(messages: Array<{ role: string; content: string }>, max = 24_000): string {
  const parts: string[] = [];
  let length = 0;
  for (const message of [...messages].reverse()) {
    if (!['user', 'assistant'].includes(message.role) || !message.content.trim()) continue;
    const part = `${message.role === 'user' ? 'The person' : 'The agent'}: ${clip(message.content.trim(), 4_000)}`;
    if ((length += part.length) > max) break;
    parts.unshift(part);
  }
  return parts.join('\n\n');
}


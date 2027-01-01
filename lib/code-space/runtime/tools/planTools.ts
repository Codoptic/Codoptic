import { type CodeSpaceClarifyingQuestion } from '@/lib/code-space/core';
import { type ToolCall } from '@/lib/agent/providers';
import { planContainsRequiredSections, REQUIRED_PLAN_SECTIONS } from '../planningEngine';
import { skillWorkingCopy } from '../skillFiles';
import { findSkills, readSkillBody, skillByName } from '../skills';
import { assertPersistableWorkPackage } from '../workGraphPolicy';
import { buildAdvisorPacket } from '../roleRouting';
import { str } from './shared';
import { CodeAgentContext, ToolExecutionResult } from './context';
import type { ToolHost } from './host';
import { MODEL_SPAWN_ROLES, parseSubagentRole } from '../subagentRoles';
import { agentSpawnRequest } from '../customAgents';
import { frameSubagentResult } from '../helperBoard';
import { runTaskCreatedHooks } from '../userHooks';
import { helperHome } from '../helperRetain';
import { recordTeamDecision } from '../team/teamStore';

/**
 * Normalize a model-supplied clarifying question into the richer schema.
 *
 * Motivation vs Logic: industry-standard agents ask MCQs with a rationale and labeled
 * options, not bare strings. We accept either `options:[{label,description}]` or legacy
 * `choices:string[]`, and always populate `choices` (option labels) so older renderers and
 * answer-parsing keep working.
 */
export function parseClarifyingQuestion(
  entry: Record<string, unknown>,
  id: string,
): CodeSpaceClarifyingQuestion {
  const rawOptions = Array.isArray(entry.options) ? entry.options : [];
  const options = rawOptions
    .map((option) => {
      if (option && typeof option === 'object') {
        const record = option as Record<string, unknown>;
        const label = str(record.label) || str(record.value) || str(record.title);
        // Some models write the mark into the label, as other agents do.
        const marked = /\s*\((?:recommended|suggested)\)\s*$/i.test(label);
        return label ? { label: label.replace(/\s*\((?:recommended|suggested)\)\s*$/i, ''), description: str(record.description) || undefined, ...(record.recommended === true || marked ? { recommended: true } : {}) } : null;
      }
      return typeof option === 'string' && option ? { label: option } : null;
    })
    .filter((option): option is { label: string; description?: string; recommended?: boolean } => Boolean(option))
    // At most one suggestion, and it comes first wherever the question is shown.
    .map((option, index, all) => (option.recommended && all.findIndex((item) => item.recommended) !== index ? { label: option.label, description: option.description } : option))
    .sort((a, b) => Number(Boolean(b.recommended)) - Number(Boolean(a.recommended)));

  const legacyChoices = Array.isArray(entry.choices)
    ? entry.choices.filter((choice): choice is string => typeof choice === 'string')
    : [];
  const choices = options.length ? options.map((option) => option.label) : legacyChoices;

  return {
    id,
    // Trimmed: a whitespace-only question is no question (audit AU-8).
    question: str(entry.question).trim(),
    choices,
    allowMultiple: entry.allowMultiple === true,
    rationale: str(entry.rationale) || undefined,
    ...(str(entry.header).trim() ? { header: str(entry.header).trim().slice(0, 24) } : {}),
    options: options.length ? options : undefined,
  };
}

/** A background helper's wall-clock limit: at least 30 s when the call names one. Unnamed, there is no limit. */
const HELPER_TIMEOUT_MIN_SECONDS = 30;
/** One wait_subagents call returns after this long at most; the helpers go on and can be waited for again. */
const WAIT_MAX_SECONDS = 3600;

/** A helper works until it is done unless the call sets a time. */
export function helperTimeoutMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(HELPER_TIMEOUT_MIN_SECONDS, value) * 1000 : undefined;
}

/** A named time limit, and the background fields when the helper is started in the background. */
function spawnFields(call: ToolCall): { timeoutMs?: number; background?: true; callId?: string } {
  const timeoutMs = helperTimeoutMs(call.input.timeout_seconds);
  if (call.input.background === true) return { background: true, timeoutMs, callId: call.id };
  return timeoutMs !== undefined ? { timeoutMs } : {};
}

/** Code-mode: delegate a subtask to an isolated subagent (wired by the runtime). */
export async function spawnSubagentTool(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  if (!ctx.spawnSubagent)
    return { content: 'Subagent spawning is not available in this run.', isError: true };
  let role = str(call.input.role);
  const task = str(call.input.task);
  // Going on with a finished helper: only its new task is taken. Its role, tools and files stay as they were.
  const continueId = str(call.input.continue).trim();
  if (continueId) {
    if (!task.trim()) return { content: 'spawn_subagent with "continue" needs "task": the new instruction for that helper.', isError: true };
    const continued = await ctx.spawnSubagent({
      role: '',
      task,
      continueFrom: continueId,
      ...spawnFields(call),
    });
    return frameSubagentResult(continued);
  }
  let agentName = str(call.input.agent);
  // Models often name a built-in role as the agent. Unless a file defines an agent of that name, the role is what is meant.
  if (agentName && !ctx.customAgents?.some((item) => item.name === agentName) && parseSubagentRole(agentName)) {
    role ||= agentName;
    agentName = '';
  }
  if (!task || (!role && !agentName))
    return { content: 'spawn_subagent requires "task" and either "role" or "agent".', isError: true };
  if (agentName) {
    // A custom agent is defined by a file the user or a trusted repository wrote. It can only narrow a helper: no
    // write tool means read-only, and a write tool means its own worktree (see agentSpawnRequest).
    const agent = ctx.customAgents?.find((item) => item.name === agentName);
    if (!agent) {
      const available = ctx.customAgents?.map((item) => item.name) ?? [];
      return { content: `Unknown agent "${agentName.slice(0, 40)}". ${available.length ? `Available: ${available.join(', ')}.` : 'No custom agents are available in this run.'}`, isError: true };
    }
    const base = agentSpawnRequest(agent, task);
    const extraDenied = Array.isArray(call.input.disallowedTools) ? call.input.disallowedTools.filter((tool): tool is string => typeof tool === 'string').slice(0, 100) : [];
    const spawned = await ctx.spawnSubagent({
      ...base,
      disallowedTools: [...(base.disallowedTools ?? []), ...extraDenied],
      ...spawnFields(call),
    });
    return frameSubagentResult(spawned);
  }
  // The model asks only for the roles it is offered; an unknown role is an error (audit M-01, T-S2, T-S3).
  const requested = parseSubagentRole(role);
  const isolation = call.input.isolation === 'worktree' ? 'worktree' : undefined;
  const files = Array.isArray(call.input.files) ? call.input.files.filter((file): file is string => typeof file === 'string' && file.trim() !== '') : [];
  // An implementer edits files, so the model gets one in its own worktree (its work comes back on a branch), or in this
  // tree for the files it names and no others. Governed packages still start implementers on their
  // own (audit M-01).
  const offered = requested && (MODEL_SPAWN_ROLES.includes(requested) || (requested === 'implementer' && (isolation === 'worktree' || files.length > 0)));
  if (!requested || !offered)
    return {
      content: `Unknown subagent role "${role.slice(0, 40)}". Use one of: ${MODEL_SPAWN_ROLES.join(', ')}${requested === 'implementer' ? ' (implementer needs files, the paths it writes, or isolation "worktree")' : ', or implementer with files (the paths it writes) or isolation "worktree"'}.`,
      isError: true,
    };
  const allowedTools = Array.isArray(call.input.allowedTools)
    ? call.input.allowedTools.filter((tool): tool is string => typeof tool === 'string')
    : undefined;
  const disallowedTools = Array.isArray(call.input.disallowedTools)
    ? call.input.disallowedTools.filter((tool): tool is string => typeof tool === 'string').slice(0, 100)
    : undefined;
  const result = await ctx.spawnSubagent({
    role,
    task,
    readOnly: call.input.readOnly === true ? true : undefined,
    allowedTools,
    disallowedTools,
    isolation,
    ...(requested === 'implementer' && !isolation ? { ownedFiles: files } : {}),
    ...spawnFields(call),
  });
  // The child's text is data. It is framed so the parent weighs it rather than obeys it, and the child cannot end the
  // frame early by writing the closing tag (audit M-04, T-S6). A verdict is not read from this text (audit H-05).
  // The body is clipped on its own so a long summary never cuts off the closing tag.
  return frameSubagentResult(result);
}

/** The ids the main agent named, or none (all helpers). */
function helperIds(value: unknown): string[] | undefined {
  const ids = Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id.trim() !== '').map((id) => id.trim()) : [];
  return ids.length ? ids : undefined;
}

/** Waits for background helpers and collects their reports. timeout_seconds 0 only reports where they are. */
export async function waitSubagentsTool(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  if (!ctx.helpers) return { content: 'Background helpers are not available in this run.', isError: true };
  const seconds = typeof call.input.timeout_seconds === 'number' && Number.isFinite(call.input.timeout_seconds) ? call.input.timeout_seconds : 300;
  const timeoutMs = Math.min(WAIT_MAX_SECONDS, Math.max(0, seconds)) * 1000;
  const result = await ctx.helpers.wait(helperIds(call.input.ids), { mode: call.input.mode === 'any' ? 'any' : 'all', timeoutMs });
  return { content: result.text, isError: !result.ok, recoverable: !result.ok };
}

/** Sends a running background helper a note, read at its next step. */
export function messageSubagentTool(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  if (!ctx.helpers) return { content: 'Background helpers are not available in this run.', isError: true };
  const result = ctx.helpers.message(str(call.input.id).trim(), str(call.input.text));
  return { content: result.text, isError: !result.ok, recoverable: !result.ok };
}

/** Stops a running background helper. It keeps the changes it made, and its report comes at the next turn. */
export function stopSubagentTool(host: ToolHost, call: ToolCall, ctx: CodeAgentContext): ToolExecutionResult {
  if (!ctx.helpers) return { content: 'Background helpers are not available in this run.', isError: true };
  const result = ctx.helpers.stop(str(call.input.id).trim());
  return { content: result.text, isError: !result.ok, recoverable: !result.ok };
}

const MAX_CLARIFYING_QUESTIONS = 4;
const MIN_OPTIONS = 2;
const MAX_OPTIONS = 4;

/**
 * Check a batch of model-written questions against the contract the UI renders (the same shape
 * Claude Code's AskUserQuestion uses): 1-4 questions, each with text and 2-4 distinct options.
 * Returns the problems so they can go back to the model, instead of dropping bad questions silently.
 */
export function validateClarifyingQuestions(questions: CodeSpaceClarifyingQuestion[], rawCount: number): string[] {
  const problems: string[] = [];
  if (rawCount === 0) problems.push('"questions" is empty.');
  if (rawCount > MAX_CLARIFYING_QUESTIONS) problems.push(`Ask at most ${MAX_CLARIFYING_QUESTIONS} questions at once (you sent ${rawCount}); keep the ones that change the plan.`);
  const seenQuestions = new Set<string>();
  questions.forEach((entry, index) => {
    const label = `Question ${index + 1}`;
    if (!entry.question) problems.push(`${label} has no question text.`);
    const key = entry.question.trim().toLowerCase();
    if (key && seenQuestions.has(key)) problems.push(`${label} repeats an earlier question.`);
    seenQuestions.add(key);
    const unique = new Set(entry.choices.map((choice) => choice.trim().toLowerCase()));
    if (entry.choices.length < MIN_OPTIONS) problems.push(`${label} needs at least ${MIN_OPTIONS} options (the user can always type their own answer).`);
    else if (entry.choices.length > MAX_OPTIONS) problems.push(`${label} has ${entry.choices.length} options; offer at most ${MAX_OPTIONS}.`);
    if (unique.size !== entry.choices.length) problems.push(`${label} has duplicate options.`);
  });
  return problems;
}

/** Plan-mode terminal tool: record 1-4 validated clarifying questions (rationale + labeled options) and pause. */
export function askClarifyingQuestions(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): ToolExecutionResult {
  const raw = (Array.isArray(call.input.questions) ? call.input.questions : []).filter(
    (entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object',
  );
  // A second call in the same turn would replace the first question set unseen by the user (audit AU-7).
  if (ctx.planClarification) {
    return {
      content: 'Questions already recorded in this turn. Put every question in one ask_clarifying_questions call; the run pauses after this turn.',
      isError: true,
      recoverable: true,
    };
  }
  const questions = raw.map((entry, index) => parseClarifyingQuestion(entry, `clarify:${ctx.runId}:${index}`));
  const problems = validateClarifyingQuestions(questions, raw.length);
  if (problems.length) {
    return {
      content: `Questions not recorded. Fix these and call ask_clarifying_questions again:\n- ${problems.join('\n- ')}\nEach item is {question, rationale, options:[{label, description}]}.`,
      isError: true,
      recoverable: true,
    };
  }
  ctx.planClarification = { questions };
  return {
    content: `Recorded ${questions.length} clarifying question(s). Stop now — the run will pause for the user to answer.`,
  };
}

/** Plan-mode terminal tool: validate and record the model-authored plan artifact. */
export function writePlanArtifactTool(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): ToolExecutionResult {
  const planMarkdown = str(call.input.planMarkdown);
  if (!planMarkdown.trim())
    return { content: 'write_plan_artifact requires non-empty "planMarkdown".', isError: true };
  if (!planContainsRequiredSections(planMarkdown)) {
    const missing = REQUIRED_PLAN_SECTIONS.filter(
      (section) => !planMarkdown.includes(`## ${section}`),
    );
    return {
      content: `Plan artifact is missing required sections: ${missing.join(', ')}. Add every required "## <section>" heading (grounded in the evidence you read) and call write_plan_artifact again.`,
      isError: true,
    };
  }
  // An omitted list is what the run actually read; an explicit list (even an empty one) is taken as given. Before this a plan with no
  // list was recorded "for review" and the agent wrote the whole plan again (probe P09).
  const inspectedFiles = Array.isArray(call.input.inspectedFiles)
    ? call.input.inspectedFiles.filter((file): file is string => typeof file === 'string')
    : Array.from(ctx.readFiles ?? []).slice(0, 200);
  // A plan is ready only when the agent names the files it read and the commands that will check the change, as
  // fields. Without either it is recorded for review, not verified (audit: a plan written before any read, or with no
  // command, reached "verified"). The commands were read from the validation section's words against a list of tool
  // names, so "run the project's test script" failed and "open the node list page" passed (keyword-gate audit #6).
  const validationCommands = Array.isArray(call.input.validationCommands)
    ? call.input.validationCommands.filter((command): command is string => typeof command === 'string' && command.trim().length > 0)
    : [];
  const ready = call.input.status !== 'needs_review' && inspectedFiles.length > 0 && validationCommands.length > 0;
  ctx.planArtifactRequest = {
    planMarkdown,
    summary: str(call.input.summary) || 'Implementation plan ready.',
    inspectedFiles,
    status: ready ? 'ready' : 'needs_review',
  };
  if (!ready)
    return { content: 'Plan artifact recorded for review. To mark it ready, list the files you read in inspectedFiles and the commands that will check the change in validationCommands. Stop now — do not call any more tools.' };
  return { content: 'Plan artifact recorded. Stop now — do not call any more tools.' };
}

export async function todoWrite(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const todos = Array.isArray(call.input.todos) ? call.input.todos : [];
  const texts = todos
    .filter((item): item is { text: string } => Boolean(item && typeof item === 'object' && 'text' in item))
    .map((item) => String(item.text));
  if (ctx.userHooks?.hooks?.TaskCreated?.length) {
    const hooked = await runTaskCreatedHooks(ctx.userHooks, { root: ctx.root, runId: ctx.runId, texts });
    if (hooked.notice) await ctx.emitRuntime('hook.notice', { event: 'TaskCreated', message: hooked.notice });
    if (hooked.block) return { content: `The task list was not written: ${hooked.reason ?? 'a TaskCreated hook refused it.'}`, isError: true, recoverable: true };
  }
  const result = ctx.todoBoard?.writeChecked(
    todos
      .filter((item): item is { text: string; id?: string; done?: boolean; requirementId?: string; dependsOn?: unknown; files?: unknown } =>
        Boolean(item && typeof item === 'object' && 'text' in item),
      )
      .map((item) => ({
        id: typeof item.id === 'string' ? item.id : undefined,
        text: String(item.text),
        done: Boolean(item.done),
        requirementId: typeof item.requirementId === 'string' ? item.requirementId : undefined,
        dependsOn: Array.isArray(item.dependsOn) ? item.dependsOn.filter((dep): dep is string => typeof dep === 'string') : undefined,
        files: Array.isArray(item.files) ? item.files.filter((file): file is string => typeof file === 'string') : undefined,
      })),
  );
  // A list with a loop in it is refused whole, and the list stays as it was.
  if (result && !result.ok) return { content: result.reason, isError: true, recoverable: true };
  const written = result?.items ?? [];
  for (const todo of written) {
    void ctx.emit({
      type: 'todo_created',
      todo: { id: todo.id, text: todo.text, done: todo.done },
    });
  }
  const notes = result?.notes ?? [];
  // The lead's team decision on this plan, when it gave one (team: true or false, with a short reason).
  const decision = teamDecisionOf(call.input);
  if (decision && ctx.root) recordTeamDecision(ctx.root, helperHome(ctx.runId, ctx.sessionId), { ...decision, runId: ctx.runId });
  const teamLine = decision ? [`Team: ${decision.team ? 'yes' : 'no, one agent'}. ${decision.reason}`] : [];
  return { content: [ctx.todoBoard?.format() || 'todo_write requires a live todo board.', ...notes.map((note) => `Note: ${note}`), ...teamLine].join('\n') };
}

/** The team decision a todo_write carries: `team` must be a boolean, and the reason is kept short. Absent: no decision. */
export function teamDecisionOf(input: Record<string, unknown>): { team: boolean; reason: string; title: string } | undefined {
  if (typeof input.team !== 'boolean') return undefined;
  const reason = typeof input.teamReason === 'string' ? input.teamReason.replace(/\s+/g, ' ').trim().slice(0, 240) : '';
  const title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
  return { team: input.team, reason: reason || (input.team ? 'The steps can run at once.' : 'The steps depend on each other.'), title: title || 'Plan' };
}

export function todoUpdate(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): ToolExecutionResult {
  const updated = ctx.todoBoard?.update(str(call.input.id), {
    text: str(call.input.text) || undefined,
    done: typeof call.input.done === 'boolean' ? call.input.done : undefined,
  });
  if (!updated)
    return { content: `Unknown todo ${str(call.input.id)}`, isError: true, recoverable: true };
  void ctx.emit({ type: 'todo_updated', todoId: updated.id, done: updated.done });
  return { content: ctx.todoBoard?.format() || updated.text };
}

export async function readSkill(host: ToolHost, call: ToolCall, ctx?: CodeAgentContext): Promise<ToolExecutionResult> {
  const disk = ctx?.diskSkills ?? [];
  const id = str(call.input.id);
  if (!id && str(call.input.query)) return { content: findSkills(str(call.input.query), disk) };
  const body = readSkillBody(id, disk);
  if (body) {
    const skill = skillByName(id, disk);
    const copy = skill && body.includes(skill.folder ?? '\0') ? await skillWorkingCopy(skill) : null;
    return { content: copy ? body.split(skill!.folder!).join(copy) : body };
  }
  return { content: `There is no skill ${id || '(no id given)'}. ${id ? findSkills(id.replace(/[:-]/g, ' '), disk) : 'Give an id, or a query to find one.'}`, isError: true, recoverable: true };
}

export async function proposeWorkGraph(
  host: ToolHost,
  call: ToolCall,
  ctx: CodeAgentContext,
): Promise<ToolExecutionResult> {
  const packages = Array.isArray(call.input.packages) ? call.input.packages : [];
  try {
    for (const [index, raw] of packages.entries()) {
      const pkg = raw as {
        id?: string;
        role?: string;
        task?: string;
        independent?: boolean;
        dependencies?: string[];
      };
      assertPersistableWorkPackage({
        id: pkg.id || `work:${ctx.runId}:${index + 1}`,
        role: (pkg.role || 'explorer') as import('../subagentRunner').SubagentRole,
        title: pkg.task || 'package',
        task: pkg.task || '',
        readOnly: true,
        dependencies: pkg.dependencies ?? [],
        independent: pkg.independent,
        depth: 0,
        reason: 'model-authored',
      });
    }
    const graphPackages = packages.map((raw, index) => {
      const pkg = raw as {
        id?: string;
        role?: string;
        task?: string;
        independent?: boolean;
        dependencies?: string[];
      };
      return {
        id: pkg.id || `work:${ctx.runId}:${index + 1}`,
        role: (pkg.role || 'explorer') as import('../subagentRunner').SubagentRole,
        title: pkg.task || 'package',
        task: pkg.task || '',
        readOnly: true,
        dependencies: pkg.dependencies ?? [],
        independent: pkg.independent,
        depth: 0,
        reason: 'model-authored',
      };
    });
    const persisted = ctx.persistWorkGraph
      ? await ctx.persistWorkGraph(graphPackages)
      : `${packages.length} package(s) accepted in-memory`;
    return { content: `Accepted ${packages.length} model-authored work package(s). ${persisted}` };
  } catch (error) {
    return {
      content: error instanceof Error ? error.message : String(error),
      isError: true,
      recoverable: true,
    };
  }
}

export function consultAdvisor(host: ToolHost, call: ToolCall): ToolExecutionResult {
  return {
    content: buildAdvisorPacket({
      goal: str(call.input.goal),
      recentTools: Array.isArray(call.input.recentTools) ? call.input.recentTools.map(String) : [],
      failingTests: Array.isArray(call.input.failingTests)
        ? call.input.failingTests.map(String)
        : [],
    }),
  };
}

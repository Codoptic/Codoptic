import type { CodeSpaceUndo } from '@/lib/code-space/core';
import { readableResult } from '@/lib/mcpApps/cardWords';
import { splitAttached, type AttachedFile } from '@/lib/remote/attachmentLimits';
import { compactDiff, diffLines } from '@/lib/text/diffLines';
import type { AgentRunFeedEntry, CodeSpaceAgentSession } from '@/lib/code-space/core';
import type { CodeSpacePendingDiff } from './diffHunks';
import { countDiffLines } from './diffHunks';
import { agentDisplayDedupeKey, agentMessageText, sanitizeAgentDisplayText } from '@/lib/code-space/agent/displaySanitizer';
import { isRunLimitMessage } from '@/lib/code-space/runLimitMessage';
import type { RunEvidence } from '@/lib/code-space/agent/runEvidence';
import { foldWorkflowRuns, type WorkflowRunView } from '@/lib/code-space/runtime/workflows/workflowView';
import type { ImproveSettings } from '@/lib/code-space/runtime/goalStore';

export type AgentTimelineItem =
  | { id: string; kind: 'user_prompt'; content: string; files?: AttachedFile[]; messageId: string; createdAt: number; /** The request never reached the agent: offer a Retry. */ notSent?: boolean; notSentReason?: 'offline' | 'unreachable' }
  | { id: string; kind: 'assistant_text'; content: string; createdAt: number; /** The chat message this text came from, when it is one (used by Branch from here). */ messageId?: string }
  | { id: string; kind: 'status_summary'; text: string; status?: AgentRunFeedEntry['status']; createdAt: number }
  /** A progress line with one button to the Plugins page (Connect an app, or Sign in again). Shown as a card, not in run details. */
  | { id: string; kind: 'app_action'; title: string; detail?: string; action: { label: string; href: string }; status?: AgentRunFeedEntry['status']; createdAt: number }
  /** A measure card the agent proposed (propose_number_goal): the person starts it or not. */
  | { id: string; kind: 'improve_card'; settings: ImproveSettings; reason: string; createdAt: number }
  | {
      /** Consecutive tool calls between two messages, shown as one compact, expandable line. */
      id: string;
      kind: 'tool_group';
      text: string;
      calls: AgentToolLine[];
      running: boolean;
      failed: number;
      createdAt: number;
    }
  | { id: string; kind: 'run_details'; lines: Array<{ id: string; text: string; status?: AgentRunFeedEntry['status'] }>; createdAt: number }
  | {
      id: string;
      kind: 'patch_card';
      diffId: string;
      filePath: string;
      title: string;
      added: number;
      removed: number;
      hunks: number;
      diff: string;
      status: 'pending' | 'applied' | 'failed' | 'rejected';
      explanation?: string;
      createdAt: number;
    }
  | { id: string; kind: 'file_group'; count: number; files: string[]; createdAt: number }
  | { id: string; kind: 'review_gate'; count: number; createdAt: number }
  | { id: string; kind: 'workflow_run'; run: WorkflowRunView; createdAt: number }
  | { id: string; kind: 'validation_summary'; command: string; status: 'passed' | 'failed' | 'skipped'; output?: string; createdAt: number }
  /** `ownCopyPrompt`: the refused request, which its own copy can run instead. */
  | { id: string; kind: 'error'; text: string; ownCopyPrompt?: string; createdAt: number }
  /** A screenshot or console lines from the agent's browser, shown with its own card. */
  | { id: string; kind: 'evidence'; title: string; evidence: RunEvidence; createdAt: number }
  /** What the browser showed, one after another, folded into one line. */
  | { id: string; kind: 'evidence_group'; items: Array<{ id: string; kind: 'evidence'; title: string; evidence: RunEvidence; createdAt: number }>; createdAt: number };

export interface AgentToolLine {
  id: string;
  name: string;
  /** One line in the words a person would use: "Read src/app.ts", "Ran npm test". */
  label: string;
  status: 'queued' | 'running' | 'success' | 'error';
  /** Output or error, already shortened for display. */
  detail?: string;
  filePath?: string;
  /** The picture an image tool saved in the project, shown as a card in the chat. */
  picturePath?: string;
  /** The picture job an image tool started: its line shows what is happening, with Stop. */
  jobId?: string;
  /** A stored research report this step wrote. */
  reportHref?: string;
  /** Pictures a tool server returned, by their id in the attachment store: shown small on the line; each opens larger. */
  pictures?: string[];
  /** Links a tool server returned that the person may open: http and https only. */
  links?: Array<{ uri: string; name: string }>;
  /** The app view this call's tool declares: shown as a card in the chat (components/chat/AppCard.tsx). */
  card?: { uri: string; server: string; tool: string; key?: string; htmlHash?: string; resultId?: string };
  /** An Undo for this call's change (a memory saved), shown on the line until it lapses. */
  undo?: CodeSpaceUndo;
}

/** The address as a safe link, or null for any other scheme (javascript:, file:, data:) or a broken address. */
export function safeHttpLink(uri: string): string | null {
  try {
    const url = new URL(uri);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Runtime set-up steps reported as tools; they belong in the run details, not the conversation. */
export const INTERNAL_STEPS = new Set([
  'classify_task',
  'load_project_rules',
  'load_project_memories',
  'context_graph',
  'validation_strategy',
  'knowledge_graph',
  'build_context',
  'plan_validation',
]);
/** Tools that have their own presentation (patch cards, the todo list, question cards, the final reply). */
export const SHOWN_ELSEWHERE = new Set([
  'edit_file',
  'create_files',
  'create_directory',
  'attempt_completion',
  'ask_clarifying_questions',
  'todo_write',
  'todo_update',
  'write_plan_artifact',
]);

export interface BuildAgentTimelineInput {
  session: CodeSpaceAgentSession | null;
  pendingDiffs: CodeSpacePendingDiff[];
  appliedDiffs: Array<{
    filePath: string;
    beforeContent: string;
    afterContent: string;
    deleted?: boolean;
    acceptedAt: number;
  }>;
}

const MAX_INLINE_PATCH_CARDS = 4;

export function buildAgentTimeline({ session, pendingDiffs, appliedDiffs }: BuildAgentTimelineInput): AgentTimelineItem[] {
  if (!session) return [];
  const items: AgentTimelineItem[] = [];
  const seenDisplay = new Set<string>();

  // The model's own messages are all shown; only an exact repeat of the message just before it is
  // dropped. A session-wide key that maps digits to # hid "Found 5 issues" after "Found 3 issues".
  let previousAssistantText = '';
  const pushAssistantText = (id: string, content: string, createdAt: number, messageId?: string) => {
    const clean = agentMessageText(content);
    if (!clean || clean === previousAssistantText) return;
    // Repeated "the run is blocked" catch-ups collapse to one, across the whole session.
    const key = agentDisplayDedupeKey(clean);
    if (key.startsWith('blocked:')) {
      if (seenDisplay.has(key)) return;
      seenDisplay.add(key);
    }
    previousAssistantText = clean;
    items.push({ id, kind: 'assistant_text', content: clean, createdAt, messageId });
  };

  const pushStatusSummary = (id: string, text: string, status: AgentRunFeedEntry['status'] | undefined, createdAt: number) => {
    const clean = sanitizeAgentDisplayText(text);
    if (!clean) return;
    const key = agentDisplayDedupeKey(clean);
    if (key && seenDisplay.has(key)) return;
    if (key) seenDisplay.add(key);
    items.push({ id, kind: 'status_summary', text: clean, status, createdAt });
  };

  let lastUserPrompt = '';
  for (const message of session.messages) {
    if (message.role === 'user') lastUserPrompt = splitAttached(message.content).text;
    if (message.role === 'system') {
      // "⚠ <reason>" notices (a failed run, an interrupted run, an unconfirmed stop) are why the run stopped;
      // without them the panel said only "Run stopped with an error". The run-limit refusal has its own notice,
      // and other system messages (Fresh Start context) are for the model, so neither is shown here.
      const notice = message.content.startsWith('⚠') ? message.content.replace(/^⚠\s*/, '').trim() : '';
      if (notice && !isRunLimitMessage(notice)) {
        const text = sanitizeAgentDisplayText(notice) || notice;
        const ownCopyPrompt = message.metadata?.offerOwnCopy && lastUserPrompt ? lastUserPrompt : undefined;
        items.push({ id: `notice:${message.id}`, kind: 'error', text, ...(ownCopyPrompt ? { ownCopyPrompt } : {}), createdAt: message.createdAt });
      } else if (message.metadata?.notice === true) {
        // A notice for the person that is not an error, such as a message the run ended before reading.
        pushStatusSummary(`notice:${message.id}`, message.content, undefined, message.createdAt);
      }
      continue;
    }
    if (message.role === 'tool') continue;
    if (message.role === 'user') {
      previousAssistantText = '';
      const { text, files: listed } = splitAttached(message.content);
      const files = message.metadata?.attachments ?? listed;
      items.push({ id: `message:${message.id}`, kind: 'user_prompt', content: text, ...(files.length ? { files } : {}), ...(message.metadata?.notSent ? { notSent: true, notSentReason: message.metadata.notSentReason } : {}), messageId: message.id, createdAt: message.createdAt });
      continue;
    }
    pushAssistantText(`message:${message.id}`, message.content, message.createdAt, message.id);
  }

  items.push(...buildToolGroups(session));

  // Claude Code style: the conversation holds the model's words, tool lines, patches and results.
  // Runtime progress ("Waiting for model turn", key rotation, phase changes) goes in one collapsed panel.
  const details: Array<Extract<AgentTimelineItem, { kind: 'run_details' }>['lines'][number] & { at: number }> = [];
  let previousProgressTitle = '';
  let lastDetailAt = 0;
  for (const call of session.toolCalls) {
    if (!INTERNAL_STEPS.has(call.name)) continue;
    const status = call.status === 'error' ? 'error' : call.status === 'success' ? 'success' : call.status === 'queued' ? 'pending' : 'running';
    details.push({ id: `step:${call.id}`, text: call.name.replace(/_/g, ' '), status, at: call.createdAt });
    lastDetailAt = Math.max(lastDetailAt, call.createdAt);
  }
  for (const entry of session.runFeed ?? []) {
    if (entry.improve) {
      items.push({ id: `improve:${entry.id}`, kind: 'improve_card', settings: entry.improve.settings, reason: entry.improve.reason, createdAt: entry.createdAt });
      continue;
    }
    if (entry.kind === 'progress' && entry.action && entry.title) {
      items.push({ id: `app:${entry.id}`, kind: 'app_action', title: sanitizeAgentDisplayText(entry.title) || entry.title, detail: entry.detail, action: entry.action, status: entry.status, createdAt: entry.createdAt });
      continue;
    }
    if (entry.kind === 'progress' && entry.title && !isNoisyProgress(entry.title)) {
      const cleanTitle = sanitizeAgentDisplayText(entry.title);
      const normalizedTitle = cleanTitle.trim().toLowerCase();
      if (!cleanTitle || normalizedTitle === previousProgressTitle) continue;
      previousProgressTitle = normalizedTitle;
      details.push({ id: `feed:${entry.id}`, text: cleanTitle, status: entry.status, at: entry.createdAt });
      lastDetailAt = Math.max(lastDetailAt, entry.createdAt);
    } else if (entry.kind === 'evidence' && entry.evidence) {
      items.push({ id: `evidence:${entry.id}`, kind: 'evidence', title: entry.title, evidence: entry.evidence, createdAt: entry.createdAt });
    } else if (entry.kind === 'review' && entry.status && entry.status !== 'success') {
      pushStatusSummary(`feed:${entry.id}`, entry.detail ? `${entry.title}: ${entry.detail}` : entry.title, entry.status, entry.createdAt);
    }
  }

  if (details.length) {
    const lines = details
      .sort((a, b) => a.at - b.at)
      .slice(-200)
      .map(({ at: _at, ...line }) => line);
    items.push({ id: `run-details:${session.id}`, kind: 'run_details', lines, createdAt: lastDetailAt || session.updatedAt });
  }

  const patchItems = buildPatchItems(session, pendingDiffs, appliedDiffs);
  const inlinePatchItems = patchItems.slice(0, MAX_INLINE_PATCH_CARDS);
  items.push(...inlinePatchItems);
  if (patchItems.length > inlinePatchItems.length) {
    const hidden = patchItems.slice(inlinePatchItems.length);
    items.push({
      id: `patch-group:${session.id}:${hidden.length}`,
      kind: 'file_group',
      count: hidden.length,
      files: hidden.map((item) => item.filePath),
      createdAt: Math.max(...hidden.map((item) => item.createdAt)),
    });
  }

  if (pendingDiffs.length > 0) {
    items.push({
      id: `review-gate:${session.id}:${pendingDiffs.length}`,
      kind: 'review_gate',
      count: pendingDiffs.length,
      createdAt: session.updatedAt + 2,
    });
  }

  for (const result of session.verificationResults) {
    if (result.status === 'passed' && !result.output.trim()) continue;
    items.push({
      id: `validation:${result.id}`,
      kind: 'validation_summary',
      command: result.command,
      status: result.status,
      // The whole output, so a check's card can open to it; CheckLine shows only the failing part when it failed.
      output: sanitizeAgentDisplayText(result.output) || undefined,
      createdAt: session.updatedAt + 3,
    });
  }

  // A saved workflow's run: one card, placed where the run started.
  for (const run of foldWorkflowRuns(session.workflowEvents ?? [], { live: LIVE_STATUSES.has(session.status) })) {
    items.push({ id: `workflow:${run.runId}`, kind: 'workflow_run', run, createdAt: run.startedAt });
  }

  return foldEvidence(items.sort((a, b) => a.createdAt - b.createdAt || orderRank(a.kind) - orderRank(b.kind)));
}

const LIVE_STATUSES = new Set<CodeSpaceAgentSession['status']>(['planning', 'applying', 'checking', 'running']);

/** The live view shows the pages as they are used. Afterwards their pictures are one line, not a screenful of cards. */
function foldEvidence(items: AgentTimelineItem[]): AgentTimelineItem[] {
  const out: AgentTimelineItem[] = [];
  for (const item of items) {
    const last = out.at(-1);
    if (item.kind !== 'evidence') out.push(item);
    else if (last?.kind === 'evidence_group') last.items.push(item);
    else out.push({ id: `group:${item.id}`, kind: 'evidence_group', items: [item], createdAt: item.createdAt });
  }
  return out;
}

const str = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

/** Shorten on code-point boundaries, so an emoji is never cut in half. */
function clipText(text: string, max: number, ellipsis = '…'): string {
  const points = Array.from(text);
  return points.length > max ? `${points.slice(0, max - (ellipsis === '…' ? 1 : 0)).join('')}${ellipsis}` : text;
}

function inputOf(call: CodeSpaceAgentSession['toolCalls'][number]): Record<string, unknown> {
  return call.input && typeof call.input === 'object' ? (call.input as Record<string, unknown>) : {};
}

/** Steps whose name says nothing to a person who does not know the tools. */
const STEP_WORDS: Record<string, string> = {
  declare_work: 'Listed what the work must deliver', mark_requirement: 'Marked a requirement', todo_write: 'Wrote the plan', todo_update: 'Updated the plan',
  propose_work_graph: 'Split up the work', record_decision: 'Noted a decision', scan_code_quality: 'Checked the code quality', read_lints: 'Checked for lint errors',
  dependency_trace: 'Traced what depends on it', repo_map: 'Mapped the project', harness_context: 'Looked at its own set-up', lsp: 'Asked the language server',
  git_status: 'Looked at what changed', git_diff: 'Looked at the changes', git_blame: 'Looked at who changed a file', git_log: 'Looked at recent commits', git_show: 'Looked at a commit', worktree_list: 'Listed the worktrees', worktree_create: 'Made a worktree', worktree_remove: 'Removed a worktree', worktree_enter: 'Entered a worktree', worktree_leave: 'Left a worktree', session_move: 'Moved this run', session_rename: 'Named this conversation', knowledge_graph: 'Looked at the project graph', edit_notebook: 'Changed a notebook cell', git_commit: 'Committed the changes', create_pull_request: 'Opened a pull request',
  read_artifact: 'Read saved output', grep_artifact: 'Searched saved output', read_skill: 'Read a skill', load_tools: 'Loaded more tools', run_script: 'Ran a script of steps',
  list_memories: 'Looked at its notes', read_memory: 'Read a note', propose_memory_update: 'Suggested a note', search_sessions: 'Searched earlier conversations',
  wait_for: 'Waited', wait_subagents: 'Waited for its helpers', message_subagent: 'Messaged a helper', stop_subagent: 'Stopped a helper', consult_advisor: 'Asked a stronger model',
  list_runs: 'Looked at other runs', read_run: 'Read another run', message_run: 'Messaged another run', start_run: 'Started another run', manage_schedule: 'Changed a schedule',
  job_list: 'Listed background jobs', restore_checkpoint: 'Went back to a checkpoint', create_directory: 'Made a folder', compile_diagram: 'Drew the diagram',
  terminal_start: 'Opened a terminal', terminal_write: 'Typed in the terminal', terminal_read: 'Read the terminal', terminal_wait: 'Waited for the terminal', terminal_signal: 'Interrupted the terminal', terminal_close: 'Closed the terminal',
  browser_open: 'Opened its test browser', browser_click: 'Clicked in its test browser', browser_type: 'Typed in its test browser', browser_scroll: 'Scrolled its test browser', browser_screenshot: 'Took a picture of the page', browser_console: 'Read the page errors', browser_eval: 'Checked the page', browser_preview_check: 'Checked the page', browser_close: 'Closed its test browser',
  simulator_screenshot: 'Took a picture of the Simulator',
};

/** "Read src/app.ts", "Search \"fetchUser\"", "Ran npm test": what a person would write in a log. */
export function describeToolCall(call: CodeSpaceAgentSession['toolCalls'][number]): AgentToolLine {
  const input = inputOf(call);
  const path = str(input.path);
  const short = (text: string, max = 90) => clipText(text.replace(/\s+/g, ' ').trim(), max);
  let label: string;
  switch (call.name) {
    case 'read_file': {
      const from = Number(input.startLine ?? input.offset ?? input.line_start);
      label = `Read ${path || 'file'}${Number.isFinite(from) && from > 1 ? ` from line ${from}` : ''}`;
      break;
    }
    case 'search_text':
      label = `Search "${short(str(input.query) || str(input.pattern), 60)}"${str(input.glob) ? ` in ${str(input.glob)}` : ''}`;
      break;
    case 'glob':
      label = `Find ${str(input.pattern) || 'files'}`;
      break;
    case 'list_files':
      label = path && path !== '.' ? `List ${path}` : 'List the project files';
      break;
    case 'run_command':
    case 'run_validation_matrix':
      label =
        call.name === 'run_validation_matrix'
          ? 'Run project checks'
          : str(input.description)
            ? short(str(input.description))
            : str(input.command)
              ? `Ran ${short(str(input.command))}`
              : 'Ran a command';
      break;
    case 'job_output':
      label = 'Check background job';
      break;
    case 'job_kill':
      label = 'Stop background job';
      break;
    case 'spawn_subagent':
      label = str(input.task) || str(input.role) ? `Helper: ${short(str(input.task) || str(input.role), 70)}` : 'Helper agent';
      break;
    case 'deep_research':
    case 'research_followup':
      label = `Research "${short(str(input.query) || str(input.question), 60)}"`;
      break;
    case 'research_web':
    case 'web_search':
      label = `Web search "${short(str(input.query) || (Array.isArray(input.queries) ? String(input.queries[0] ?? '') : ''), 60)}"`;
      break;
    case 'user_browser': {
      const action = str(input.action);
      const said = { tabs: 'Listed browser tabs', open: `Opened ${short(str(input.url).replace(/^https?:\/\/(www\.)?/, ''), 60)}`, read: str(input.query) ? `Looked for "${short(str(input.query), 50)}" on the page` : 'Read the page', click: 'Click on the page', double_click: 'Double-click on the page', right_click: 'Right-click on the page', hover: 'Point at part of the page', drag: 'Drag on the page', upload: `Give ${short(str(input.path), 50)} to the page`, back: 'Go back', forward: 'Go forward', size: input.width ? `Show the page ${str(input.width) || Number(input.width)} px wide` : 'Put the page back to its size', console: 'Read the page console', sign_in: 'Sign in', type: `Type "${short(str(input.text), 50)}"`, select: `Choose "${short(str(input.text), 50)}"`, press: `Press ${str(input.key)}`, scroll: 'Scrolled the page', screenshot: 'Took a picture of the page', close: 'Closed the tab' }[action];
      label = said ?? 'Used the browser';
      break;
    }
    case 'computer': {
      const app = str(input.app) || 'an app';
      const said = { apps: 'Listed Mac apps', open: `Opened ${app}`, read: `Read ${app}`, screenshot: `Took a picture of ${app}`, press: `Pressed a button in ${app}`, type: `Typed "${short(str(input.text), 50)}" in ${app}`, key: `Pressed ${str(input.key)} in ${app}`, menu: `Chose ${short(str(input.path), 60)} in ${app}`, scroll: `Scrolled in ${app}`, click: `Clicked in ${app}` }[str(input.action)];
      label = said ?? `Used ${app}`;
      break;
    }
    default:
      label = (STEP_WORDS[call.name] ?? call.name.replace(/_/g, ' ')) + (path ? ` ${path}` : '');
  }
  const output = typeof call.output === 'string' ? call.output : call.output == null ? '' : JSON.stringify(call.output, null, 1);
  // An app's answer reaches the model inside a frame with a notice; a person sees its words only.
  const raw = call.error || (call.name.startsWith('mcp__') ? readableResult(output) : output);
  const detail = raw ? clipText(raw, 4_000, '\n…') : undefined;
  const picturePath = PICTURE_TOOLS.has(call.name) ? call.saved?.find(isPictureFile) : undefined;
  const report = call.name === 'deep_research' || call.name === 'research_followup' ? raw.match(/^Report: (\/research\/[a-f0-9]{12})$/m)?.[1] : undefined;
  const pictures = call.media?.pictures ?? [];
  const card = call.media?.card;
  const links = (call.media?.links ?? []).flatMap((link) => {
    const href = safeHttpLink(link.uri);
    return href ? [{ uri: href, name: link.name || href }] : [];
  });
  return {
    id: call.id,
    name: call.name,
    label,
    status: call.status,
    detail,
    ...(report ? { reportHref: report } : {}),
    ...(pictures.length ? { pictures } : {}),
    ...(links.length ? { links } : {}),
    ...(card ? { card } : {}),
    ...(call.undo ? { undo: call.undo } : {}),
    filePath: call.name === 'read_file' && path ? path : undefined,
    ...(picturePath ? { picturePath } : {}),
    ...(PICTURE_TOOLS.has(call.name) && call.jobId ? { jobId: call.jobId } : {}),
  };
}

const PICTURE_TOOLS = new Set(['image_gen', 'generate_image']);

/** A picture file by its name's extension. The path comes from the tool's saved list as data, never by reading its text. */
export function isPictureFile(file: string): boolean {
  return /\.(png|jpe?g|webp)$/i.test(file);
}

function summarizeGroup(lines: AgentToolLine[]): string {
  // A read with no path is still a read; count each one rather than merging them into one "file".
  const reads = new Set(lines.filter((line) => line.name === 'read_file').map((line) => line.filePath ?? `#${line.id}`));
  const searches = lines.filter((line) => line.name === 'search_text' || line.name === 'glob' || line.name === 'list_files').length;
  const commands = lines.filter((line) => line.name === 'run_command' || line.name === 'run_validation_matrix').length;
  const parts: string[] = [];
  if (reads.size) parts.push(`Read ${reads.size} file${reads.size === 1 ? '' : 's'}`);
  if (searches) parts.push(`${parts.length ? 'searched' : 'Searched'} ${searches} time${searches === 1 ? '' : 's'}`);
  if (commands) parts.push(`${parts.length ? 'ran' : 'Ran'} ${commands} command${commands === 1 ? '' : 's'}`);
  const other = lines.length - lines.filter((line) => ['read_file', 'search_text', 'glob', 'list_files', 'run_command', 'run_validation_matrix'].includes(line.name)).length;
  if (other) parts.push(`${parts.length ? '' : 'Used '}${other} other tool${other === 1 ? '' : 's'}`.trim());
  if (lines.length === 1) return lines[0]!.label;
  return parts.join(', ');
}

/** Tool calls between two chat messages become one compact group, in time order. */
function buildToolGroups(session: CodeSpaceAgentSession): AgentTimelineItem[] {
  const calls = session.toolCalls
    .filter((call) => !INTERNAL_STEPS.has(call.name) && !SHOWN_ELSEWHERE.has(call.name))
    .sort((a, b) => a.createdAt - b.createdAt);
  const boundaries = session.messages
    .filter((message) => message.role === 'user' || message.role === 'assistant')
    .map((message) => message.createdAt)
    .sort((a, b) => a - b);
  const groups: Array<typeof calls> = [];
  let current: typeof calls = [];
  let currentBoundary = -1;
  for (const call of calls) {
    const boundary = boundaries.filter((at) => at <= call.createdAt).length;
    if (current.length && boundary !== currentBoundary) {
      groups.push(current);
      current = [];
    }
    currentBoundary = boundary;
    current.push(call);
  }
  if (current.length) groups.push(current);
  // A run that is over has no step still going: one it never finished is shown as stopped, not with a spinner.
  // The conversation may have gone on since, so each notice of a stop ends the steps before it.
  const stops = session.messages.filter((message) => message.role === 'system' && message.content.startsWith('⚠')).map((message) => message.createdAt);
  const over = (at: number) => ['interrupted', 'cancelled'].includes(session.status) || stops.some((stop) => stop > at);
  return groups.map((group) => {
    const lines = group.map((call) => describeToolCall(over(call.createdAt) && (call.status === 'running' || call.status === 'queued') ? { ...call, status: 'error', error: 'Not done: the run stopped first.' } : call));
    return {
      id: `tools:${group[0]!.id}`,
      kind: 'tool_group' as const,
      text: summarizeGroup(lines),
      calls: lines,
      running: lines.some((line) => line.status === 'running' || line.status === 'queued'),
      failed: lines.filter((line) => line.status === 'error').length,
      createdAt: group[0]!.createdAt,
    };
  });
}

function buildPatchItems(
  session: CodeSpaceAgentSession,
  pendingDiffs: CodeSpacePendingDiff[],
  appliedDiffs: BuildAgentTimelineInput['appliedDiffs'],
): Extract<AgentTimelineItem, { kind: 'patch_card' }>[] {
  const items = new Map<string, Extract<AgentTimelineItem, { kind: 'patch_card' }>>();
  for (const patch of session.patchHistory ?? []) {
    items.set(`history:${patch.patchId}`, {
      id: `patch:${patch.patchId}`,
      kind: 'patch_card',
      diffId: patch.patchId,
      filePath: patch.filePath,
      title: basename(patch.filePath),
      added: patch.added,
      removed: patch.removed,
      hunks: patch.hunks,
      diff: patch.diff,
      status: patch.status,
      explanation: patch.explanation,
      createdAt: patch.createdAt,
    });
  }
  for (const diff of pendingDiffs) {
    const counts = countDiffLines(diff.unifiedDiff, diff.hunks);
    items.set(`pending:${diff.diffId}`, {
      id: `pending:${diff.diffId}`,
      kind: 'patch_card',
      diffId: diff.diffId,
      filePath: diff.filePath,
      title: basename(diff.filePath),
      added: counts.added,
      removed: counts.removed,
      hunks: diff.hunks?.length || 1,
      diff: diff.unifiedDiff ?? `${diff.oldContent}\n---\n${diff.newContent}`,
      status: 'pending',
      explanation: diff.explanation,
      createdAt: session.updatedAt + 1,
    });
  }
  for (const diff of appliedDiffs) {
    const lines = diffLines(diff.beforeContent, diff.afterContent);
    const shown = compactDiff(lines);
    items.set(`applied:${diff.acceptedAt}:${diff.filePath}`, {
      id: `applied:${diff.acceptedAt}:${diff.filePath}`,
      kind: 'patch_card',
      diffId: `applied:${diff.acceptedAt}:${diff.filePath}`,
      filePath: diff.filePath,
      title: basename(diff.filePath),
      // A file that did not exist, or no longer does, has no empty line of its own to count.
      added: diff.afterContent ? lines.filter((line) => line.kind === 'added').length : 0,
      removed: diff.beforeContent ? lines.filter((line) => line.kind === 'removed').length : 0,
      hunks: shown.hunks,
      diff: shown.text,
      status: 'applied',
      explanation: 'Applied change',
      createdAt: diff.acceptedAt,
    });
  }
  // The history entry, the live pending diff and the applied record are views of one change, so a file has one card: the furthest along.
  // A pending history entry is dropped when the file has a live pending diff (that one is the card the person can act on) or has been applied
  // (the pending entry is out of date).
  const livePending = new Set(pendingDiffs.map((diff) => diff.filePath));
  const applied = new Set(appliedDiffs.map((diff) => diff.filePath));
  for (const [key, item] of items) {
    if (!key.startsWith('history:') || item.status !== 'pending') continue;
    if (livePending.has(item.filePath) || applied.has(item.filePath)) items.delete(key);
  }
  // An applied change the history already describes (with its real hunk counts) is not drawn a second time from the applied record.
  const describedApplied = new Set([...items.entries()].filter(([key, item]) => key.startsWith('history:') && item.status === 'applied').map(([, item]) => item.filePath));
  for (const [key, item] of items) {
    if (key.startsWith('applied:') && describedApplied.has(item.filePath)) items.delete(key);
  }
  return Array.from(items.values()).sort((a, b) => a.createdAt - b.createdAt);
}

function basename(filePath: string): string {
  return filePath.split('/').filter(Boolean).pop() ?? filePath;
}

function orderRank(kind: AgentTimelineItem['kind']): number {
  switch (kind) {
    case 'user_prompt':
      return 0;
    case 'assistant_text':
      return 1;
    case 'status_summary':
    case 'tool_group':
    case 'evidence':
    case 'evidence_group':
      return 2;
    case 'patch_card':
      return 3;
    case 'file_group':
      return 4;
    case 'review_gate':
      return 5;
    case 'validation_summary':
      return 6;
    case 'error':
      return 7;
    case 'run_details':
      return 8;
    case 'workflow_run':
    case 'app_action':
    case 'improve_card':
      return 2;
  }
}

function isNoisyProgress(title: string): boolean {
  return /^(waiting for model turn|streaming unavailable|tracking implementation contract)[.!…]*$/i.test(title.trim());
}

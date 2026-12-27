import type { ToolCall, ToolSpec } from '@/lib/agent/providers';
import type { CodeAgentContext, ToolExecutionResult } from '@/lib/code-space/runtime/tools/context';
import { normalizeContextPath } from '@/lib/code-space/runtime/repoMap';
import { liveSearchAndRead, modelFromSession, type ResearchDeps } from './model';
import { readLocalFolders } from './local';
import { loadRecord, listRecords } from './store';
import { startResearch, stopRun } from './runs';
import { untrusted } from './text';
import type { ResearchRecord } from './types';

/**
 * The deep research tools the agent calls: deep_research (the engine), research_followup and research_report. The
 * report is returned in a short summary with a link; the whole report is in the project's Research page.
 */

/** A report returned to the agent is cut here. The rest is on its page, and research_report reads it. */
const REPORT_CHARS = 9_000;
/** How long an agent-started plan can be changed on the report page before the run starts. A choice, not a limit. */
export const AGENT_PLAN_WINDOW_MS = 60_000;

export const RESEARCH_TOOL_SPECS: ToolSpec[] = [
  {
    name: 'research_followup',
    description:
      'Ask a follow-up about a stored research report. It reuses the report\'s sources, fetches only pages it does not already have, and stores a new report that continues the first. Use the id from deep_research or research_report.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The report id, 12 hex characters.' }, question: { type: 'string' } },
      required: ['id', 'question'],
    },
  },
  {
    name: 'research_report',
    description: 'List stored research reports (no id), or read one by id: its report, what was not confirmed, and where sources disagree. A long report comes in parts: pass part for the next one.',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'Optional. Leave out to list reports.' },
        part: { type: 'number', description: 'Optional. The part of a long report to read, from 1.' },
      },
    },
  },
];

/** What a deep_research call asked for. Web is on unless only folders were named. */
export function parseSources(value: unknown): { web: boolean; folders: string[] } {
  const items = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim()) : [];
  if (!items.length) return { web: true, folders: [] };
  const web = items.some((v) => v.toLowerCase() === 'web');
  const folders = items.filter((v) => v.toLowerCase() !== 'web').map((v) => normalizeContextPath(v.replace(/^\.\//, '')));
  return { web, folders };
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Runs the engine for deep_research and waits for the report. A cancelled tool call stops the run and keeps what was found. */
export async function runDeepResearchTool(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const query = str(call.input.query).trim();
  if (!query) return { content: 'deep_research requires "query".', isError: true, recoverable: true };
  const session = ctx.modelSession;
  if (!session) return { content: 'deep_research needs the run\'s model, and this run has none. Start the research again from the chat.', isError: true, recoverable: true };
  const { web, folders } = parseSources(call.input.sources);
  if (!web && !folders.length) return { content: 'deep_research sources must name "web" or a folder inside the project.', isError: true, recoverable: true };
  const local = folders.length ? await readLocalFolders(ctx.root, folders) : { docs: [], notes: [] };
  const deps: ResearchDeps = { model: modelFromSession(session), ...liveSearchAndRead() };
  const handle = startResearch({
    question: query,
    deps,
    localDocs: local.docs,
    web,
    // The plan is shown on the report page for a short window, and can be changed there. The agent is not held for approval:
    // the run starts on its own when the window ends.
    reviewPlan: true,
    planWindowMs: AGENT_PLAN_WINDOW_MS,
    emit: (message) => void ctx.emitRuntime('tool.stdout', { tool: 'deep_research', message }),
  });
  const onAbort = () => stopRun(handle.id);
  ctx.signal?.addEventListener('abort', onAbort, { once: true });
  const record = await handle.done.finally(() => ctx.signal?.removeEventListener('abort', onAbort));
  return { content: summarise(record, local.notes) };
}

export async function runResearchFollowup(call: ToolCall, ctx: CodeAgentContext): Promise<ToolExecutionResult> {
  const id = str(call.input.id).trim();
  const question = str(call.input.question).trim();
  if (!id || !question) return { content: 'research_followup requires "id" and "question".', isError: true, recoverable: true };
  const parent = await loadRecord(id).catch(() => null);
  if (!parent) return { content: `There is no research report with id ${id}. List them with research_report.`, isError: true, recoverable: true };
  const session = ctx.modelSession;
  if (!session) return { content: 'research_followup needs the run\'s model, and this run has none.', isError: true, recoverable: true };
  const handle = startResearch({
    question,
    parent,
    deps: { model: modelFromSession(session), ...liveSearchAndRead() },
    emit: (message) => void ctx.emitRuntime('tool.stdout', { tool: 'research_followup', message }),
  });
  const onAbort = () => stopRun(handle.id);
  ctx.signal?.addEventListener('abort', onAbort, { once: true });
  const record = await handle.done.finally(() => ctx.signal?.removeEventListener('abort', onAbort));
  return { content: summarise(record, []) };
}

export async function runResearchReport(call: ToolCall): Promise<ToolExecutionResult> {
  const id = str(call.input.id).trim();
  if (!id) {
    const list = await listRecords(20);
    if (!list.length) return { content: 'No research reports are stored yet.' };
    const lines = list.map((r) => `- ${r.id} · ${r.status} · ${new Date(r.createdAt).toISOString().slice(0, 10)} · ${r.question.slice(0, 120)} (${r.sourceCount} sources)`);
    return { content: `Research reports, newest first:\n${lines.join('\n')}` };
  }
  const record = await loadRecord(id).catch(() => null);
  if (!record) return { content: `There is no research report with id ${id}.`, isError: true, recoverable: true };
  const part = Number.isInteger(call.input.part) && Number(call.input.part) > 0 ? Number(call.input.part) : 1;
  return { content: summarise(record, [], part) };
}

/** Status, check counts, lanes and the link, then one part of the report. Each part says how to read the next. */
export function summarise(record: ResearchRecord, notes: string[], part = 1): string {
  const parts = Math.max(1, Math.ceil(record.markdown.length / REPORT_CHARS));
  const head = [
    `Research ${record.id} · ${record.status}${record.stopped ? ' (stopped; what was found is kept)' : ''}`,
    `Report: /research/${record.id}`,
  ];
  if (record.error) head.push(`Note: ${record.error}`);
  if (record.check) {
    const c = record.check;
    head.push(`Check: ${c.checked} claims checked, ${c.supported} supported, ${c.partly} partly, ${c.notSupported} not supported, ${c.contradicted} contradicted, ${c.removed} removed.`);
  }
  if (record.lanes.length) head.push(`Lanes: ${record.lanes.map((l) => `${l.question} (${l.state})`).join('; ')}`);
  for (const note of notes) head.push(`Local: ${note}`);
  const from = (part - 1) * REPORT_CHARS;
  const body = record.markdown ? `\n\n${untrusted(record.markdown.slice(from, from + REPORT_CHARS))}` : '';
  const more = part < parts ? `\n…[part ${part} of ${parts}. Read the next part with research_report id=${record.id} part=${part + 1}]` : '';
  return `${head.join('\n')}${body}${more}`;
}

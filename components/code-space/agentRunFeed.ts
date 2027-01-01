import type { AgentSSEEvent } from '@/lib/code-space/agent/types';
import type { AgentRunFeedEntry, PatchHistoryEntry } from '@/lib/code-space/core';
import { conciseValidationOutput, sanitizeAgentDetailText, sanitizeAgentDisplayText } from '@/lib/code-space/agent/displaySanitizer';
import { evidenceFromRuntimeEvent } from '@/lib/code-space/agent/runEvidence';
import { contextNoticeLine, trimLineDue } from '@/lib/code-space/contextNotice';

const TRIM_FEED_PREFIX = 'feed:context:trimmed:';

const MAX_FEED_ENTRIES = 220;
/** The run has something on screen: the work panel opens its live view for it. */
export const SCREEN_ENTRY = 'feed:screen:';
/** Patch history is re-persisted with the session on every update, so it is bounded like the feed. */
export const MAX_PATCH_HISTORY_ENTRIES = 220;

export function appendRunFeedEvent(feed: AgentRunFeedEntry[] = [], event: AgentSSEEvent, now = Date.now()): AgentRunFeedEntry[] {
  // A shortened conversation: one quiet line, and at most one shortened-output line each ten minutes (contextNotice.ts).
  if (event.type === 'structured_event' && (event.event.type === 'context.trimmed' || event.event.type === 'context.compacted')) {
    const line = contextNoticeLine(event.event.type, event.event.payload as Record<string, unknown> | undefined);
    if (!line) return feed;
    if (event.event.type === 'context.trimmed') {
      const last = [...feed].reverse().find((item) => item.id.startsWith(TRIM_FEED_PREFIX));
      if (last && !trimLineDue(last.createdAt, now)) return feed;
    }
    const entry: AgentRunFeedEntry = { id: `${event.event.type === 'context.trimmed' ? TRIM_FEED_PREFIX : 'feed:context:compacted:'}${event.event.id}`, kind: 'progress', title: line, status: 'success', createdAt: now };
    return [...feed, entry].slice(Math.max(0, feed.length + 1 - MAX_FEED_ENTRIES));
  }
  const entry = runFeedEntryFromEvent(event, now);
  if (!entry) return feed;
  const existingIndex = feed.findIndex((item) => item.id === entry.id);
  const next = existingIndex >= 0
    ? feed.map((item, index) => (index === existingIndex ? { ...item, ...entry, updatedAt: now } : item))
    : [...feed, entry];
  return next.slice(Math.max(0, next.length - MAX_FEED_ENTRIES));
}

export function appendPatchHistory(history: PatchHistoryEntry[] = [], event: AgentSSEEvent): PatchHistoryEntry[] {
  if (event.type !== 'patch_history') return history;
  const existingIndex = history.findIndex((item) => item.patchId === event.patch.patchId);
  if (existingIndex >= 0) return history.map((item, index) => (index === existingIndex ? { ...item, ...event.patch } : item));
  const next = [...history, event.patch];
  return next.length > MAX_PATCH_HISTORY_ENTRIES ? next.slice(next.length - MAX_PATCH_HISTORY_ENTRIES) : next;
}

/**
 * "Confirm & validate" accepts the whole change set: in Confirm mode the files are already on disk, so their pending entries
 * are applied from that moment. Left pending, each file kept a PENDING card with Accept and Reject beside the APPLIED one
 * that validation later recorded (live UI bug, 20 Dec 2026).
 */
export function confirmPatchHistory(history: PatchHistoryEntry[] = [], confirmedPaths: Iterable<string>): PatchHistoryEntry[] {
  const confirmed = new Set(confirmedPaths);
  return history.map((patch) => (patch.status === 'pending' && confirmed.has(patch.filePath) ? { ...patch, status: 'applied' } : patch));
}

export function runFeedEntryFromEvent(event: AgentSSEEvent, now = Date.now()): AgentRunFeedEntry | null {
  if (event.type === 'agent_status') {
    return {
      id: event.status.id,
      kind: 'progress',
      title: sanitizeAgentDisplayText(event.status.title) || event.status.title,
      detail: sanitizeAgentDetailText(event.status.detail),
      status: event.status.status,
      createdAt: event.status.createdAt,
      ...(event.status.action ? { action: event.status.action } : {}),
      ...(event.status.improve ? { improve: event.status.improve } : {}),
    };
  }
  if (event.type === 'run_feed_entry') return event.entry;
  if (event.type === 'structured_event') {
    const structuredType = event.event.type;
    const payload = event.event.payload as Record<string, unknown> | undefined;
    if (structuredType === 'mcp.call.progress') {
      // The tool's own line, updated: the server's progress words are shown as data.
      const toolCallId = typeof payload?.toolCallId === 'string' ? payload.toolCallId : '';
      const tool = typeof payload?.tool === 'string' ? payload.tool : 'tool';
      if (!toolCallId) return null;
      const done = typeof payload?.progress === 'number' ? payload.progress : null;
      const total = typeof payload?.total === 'number' ? payload.total : null;
      const message = typeof payload?.message === 'string' ? payload.message.slice(0, 200) : '';
      const count = done === null ? '' : total ? `${done} of ${total}` : `${done}`;
      const detail = [count, message].filter(Boolean).join(': ') || 'working';
      return { id: `feed:tool:${toolCallId}`, kind: 'tool', title: describeTool(tool, undefined), detail, status: 'running', createdAt: event.event.createdAt };
    }
    if (structuredType === 'browser.preview.started') {
      const app = typeof payload?.app === 'string' ? payload.app : '';
      return { id: `${SCREEN_ENTRY}${event.event.runId ?? ''}`, kind: 'progress', title: app ? `Opened ${app}` : 'Opened a browser', status: 'success', createdAt: event.event.createdAt };
    }
    if (structuredType === 'browser.screenshot.created' || structuredType === 'browser.console.message') {
      const evidence = evidenceFromRuntimeEvent(structuredType, payload, event.event.runId ?? '');
      if (!evidence) return null;
      if (evidence.kind === 'screenshot') {
        return {
          id: `feed:browser:${event.event.id}`,
          kind: 'evidence',
          title: `Browser screenshot: ${evidence.title || evidence.url || 'page'}`,
          detail: evidence.url || undefined,
          status: 'success',
          evidence,
          createdAt: event.event.createdAt,
        };
      }
      const total = evidence.lines.length + evidence.omitted;
      return {
        id: `feed:console:${event.event.id}`,
        kind: 'evidence',
        title: `Browser console: ${total} line${total === 1 ? '' : 's'}`,
        status: evidence.lines.some((line) => line.levelLabel === 'Error') ? 'warning' : undefined,
        evidence,
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'subagent.plan.created') {
      const tasks = Array.isArray(payload?.tasks) ? payload.tasks : [];
      return {
        id: `feed:delegation:plan:${event.event.id}`,
        kind: 'progress',
        title: `Delegation plan created (${tasks.length} subagent${tasks.length === 1 ? '' : 's'})`,
        detail: Array.isArray(payload?.reasons) ? payload.reasons.join('; ') : undefined,
        status: 'running',
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'subagent.started') {
      return {
        id: `feed:delegation:${event.event.id}`,
        kind: 'progress',
        title: `Subagent started: ${String(payload?.role ?? 'helper')}`,
        detail: typeof payload?.task === 'string' ? payload.task.slice(0, 240) : undefined,
        status: 'running',
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'subagent.completed') {
      const success = payload?.success !== false;
      return {
        id: `feed:delegation:${event.event.id}`,
        kind: 'review',
        title: success ? `Subagent completed: ${String(payload?.role ?? 'helper')}` : `${humanizeRole(String(payload?.role ?? 'helper'))} needs attention`,
        detail: typeof payload?.summary === 'string' ? sanitizeAgentDetailText(payload.summary) : undefined,
        status: success ? 'success' : 'warning',
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'subagent.reconciled') {
      const reconciled = payload?.reconciled !== false;
      return {
        id: `feed:delegation:reconciled:${event.event.id}`,
        kind: 'review',
        title: reconciled ? 'Delegation reconciled' : 'Delegation needs review',
        status: reconciled ? 'success' : 'warning',
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'coworking.run.created') {
      return {
        id: `feed:coworking:run:${event.event.id}`,
        kind: 'progress',
        title: 'Coworking run started',
        detail: typeof payload?.artifactsPath === 'string' ? payload.artifactsPath : undefined,
        status: 'running',
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'coworking.phase.changed') {
      const phase = String(payload?.phase ?? 'executing');
      return {
        id: `feed:coworking:phase:${event.event.id}`,
        kind: phase === 'blocked' ? 'error' : phase === 'complete' ? 'done' : 'progress',
        title: `Coworking phase: ${phase}`,
        detail: Array.isArray(payload?.blockers) ? sanitizeAgentDetailText(payload.blockers.map(String).join(' ')) : undefined,
        status: phase === 'blocked' ? 'error' : phase === 'complete' ? 'success' : 'running',
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'coworking.workgraph.persisted') {
      return {
        id: `feed:coworking:workgraph:${event.event.id}`,
        kind: 'progress',
        title: `Mission board ready (${Number(payload?.packageCount ?? 0)} package(s))`,
        detail: `Ready now: ${Number(payload?.readyCount ?? 0)}`,
        status: 'success',
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'coworking.hook.completed') {
      const status = String(payload?.status ?? 'skipped');
      return {
        id: `feed:coworking:hook:${event.event.id}`,
        kind: status === 'blocked' ? 'review' : 'progress',
        title: `${String(payload?.hook ?? 'hook')} ${status}`,
        detail: typeof payload?.summary === 'string' ? sanitizeAgentDetailText(payload.summary) : undefined,
        status: status === 'blocked' ? 'warning' : status === 'passed' ? 'success' : 'pending',
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'coworking.deliverable.recorded') {
      return {
        id: `feed:coworking:deliverable:${event.event.id}`,
        kind: 'review',
        title: `Deliverable recorded: ${String(payload?.role ?? 'subagent')}`,
        detail: typeof payload?.packageId === 'string' ? payload.packageId : undefined,
        status: payload?.status === 'done' ? 'success' : 'warning',
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'memory.loaded') {
      const paths = Array.isArray(payload?.paths) ? payload.paths : [];
      return {
        id: `feed:memory:loaded:${event.event.id}`,
        kind: 'progress',
        title: paths.length ? `Loaded ${paths.length} project memor${paths.length === 1 ? 'y' : 'ies'}` : 'No project memories loaded',
        detail: paths.map(String).join(', '),
        status: 'success',
        createdAt: event.event.createdAt,
      };
    }
    if (structuredType === 'memory.update.proposed') {
      return {
        id: `feed:memory:update:${event.event.id}`,
        kind: 'review',
        title: `Memory update proposed: ${String(payload?.path ?? 'memory')}`,
        detail: typeof payload?.reason === 'string' ? payload.reason : undefined,
        status: 'pending',
        createdAt: event.event.createdAt,
      };
    }
  }
  if (event.type === 'tool_start') {
    return {
      id: `feed:tool:${event.toolCallId}`,
      kind: 'tool',
      title: describeTool(event.tool, event.input),
      detail: previewInput(event.input),
      status: 'running',
      createdAt: now,
    };
  }
  if (event.type === 'tool_result') {
    if (event.recoverable) {
      return {
        id: `feed:tool:${event.toolCallId}`,
        kind: 'progress',
        title: 'Replanning automatically',
        detail: describeTool(event.tool, undefined),
        status: 'warning',
        createdAt: now,
      };
    }
    return {
      id: `feed:tool:${event.toolCallId}`,
      kind: 'tool',
      title: event.error ? `${event.tool} failed` : `${event.tool} completed`,
      detail: event.error ?? `Completed in ${event.durationMs}ms`,
      status: event.error ? 'error' : 'success',
      createdAt: now,
    };
  }
  if (event.type === 'patch_history') {
    return {
      id: `feed:patch:${event.patch.patchId}`,
      kind: 'patch',
      title: `${event.patch.mode === 'proposed' ? 'Proposed' : 'Updated'} ${basename(event.patch.filePath)}`,
      detail: event.patch.explanation,
      status: event.patch.status === 'failed' ? 'error' : event.patch.status === 'pending' ? 'pending' : 'success',
      filePath: event.patch.filePath,
      added: event.patch.added,
      removed: event.patch.removed,
      hunks: event.patch.hunks,
      diff: event.patch.diff,
      createdAt: event.patch.createdAt,
    };
  }
  if (event.type === 'terminal_chunk') {
    // Live output of one command is one row that updates, showing the latest line; other chunks keep a row each.
    const lines = event.chunk.split('\n').map((line) => line.trim()).filter(Boolean);
    return {
      id: event.toolCallId ? `feed:terminal:${event.toolCallId}` : `feed:terminal:${now}:${Math.random().toString(36).slice(2, 7)}`,
      kind: 'terminal',
      title: event.command ? `Terminal: ${event.command}` : 'Terminal output',
      detail: event.toolCallId ? (lines[lines.length - 1] ?? '').slice(-240) : event.chunk.trim().slice(0, 240),
      status: 'running',
      command: event.command,
      createdAt: now,
    };
  }
  if (event.type === 'validation_result') {
    return {
      id: `feed:validation:${event.id}`,
      kind: 'validation',
      title: `${event.status}: ${event.command}`,
      detail: conciseValidationOutput(event.output),
      status: event.status === 'passed' ? 'success' : event.status === 'failed' ? 'error' : 'warning',
      command: event.command,
      createdAt: now,
    };
  }
  if (event.type === 'integration_review') {
    return {
      id: `feed:integration:${now}`,
      kind: 'review',
      title: event.findings.length ? `Integration review found ${event.findings.length} issue(s)` : 'Integration review passed',
      status: event.findings.length ? 'warning' : 'success',
      createdAt: now,
    };
  }
  if (event.type === 'supervisor_verdict') {
    return {
      id: `feed:supervisor:${now}`,
      kind: 'review',
      title: event.status === 'verified' ? 'Checked and verified' : 'Needs your review',
      // The closing message right below opens with the first reason, so only the others are told here.
      detail: event.blockers.length > 1 ? sanitizeAgentDetailText(event.blockers.slice(1).join(' ')) : undefined,
      status: event.status === 'verified' ? 'success' : 'warning',
      createdAt: now,
    };
  }
  if (event.type === 'tool_budget_warning') {
    return {
      id: `feed:budget:${now}`,
      kind: 'progress',
      title: `Approaching tool budget (${event.used}/${event.max})`,
      status: 'warning',
      createdAt: now,
    };
  }
  if (event.type === 'agent_error') {
    return {
      id: `feed:error:${now}`,
      kind: 'error',
      title: sanitizeAgentDisplayText(event.message) || event.message,
      status: 'error',
      createdAt: now,
    };
  }
  if (event.type === 'agent_done') {
    return {
      id: `feed:done:${now}`,
      kind: 'done',
      title: 'Run completed',
      detail: sanitizeAgentDetailText(event.summary),
      status: 'success',
      createdAt: now,
    };
  }
  return null;
}

function describeTool(tool: string, input: unknown): string {
  if (tool === 'read_file' && input && typeof input === 'object' && typeof (input as { path?: unknown }).path === 'string') {
    return `Reading ${basename((input as { path: string }).path)}`;
  }
  if (tool === 'search_text') return 'Searching repository';
  if (tool === 'edit_file') return 'Preparing code patch';
  if (tool === 'run_command') return 'Running terminal command';
  if (tool === 'list_memories') return 'Listing project memories';
  if (tool === 'read_memory') return 'Reading project memory';
  if (tool === 'propose_memory_update') return 'Proposing memory update';
  return tool.replace(/_/g, ' ');
}

function previewInput(input: unknown): string | undefined {
  if (input == null) return undefined;
  try {
    const text = JSON.stringify(input);
    return text.length > 160 ? `${text.slice(0, 159)}…` : text;
  } catch {
    return String(input);
  }
}

function basename(filePath: string): string {
  return filePath.split('/').filter(Boolean).pop() ?? filePath;
}

function humanizeRole(role: string): string {
  const cleaned = role.trim().replace(/[-_]+/g, ' ') || 'helper';
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

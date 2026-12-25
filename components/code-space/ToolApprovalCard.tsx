'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { PendingToolApproval } from '@/lib/code-space/toolApprovals';
import { fetchWithTimeout, isAbortError } from '@/lib/code-space/client/fetchWithTimeout';

interface ToolApprovalCardProps {
  approvals: PendingToolApproval[];
  /** Called after the server accepted a decision, so the parent can drop the card at once. */
  onResolved: (toolCallId: string) => void;
}

type Decision = 'once' | 'session' | 'always' | 'reject';

/** The approval to focus once `resolvedId` is gone: the next card, else the previous, else none (composer). */
export function pickNextApprovalId(approvals: PendingToolApproval[], resolvedId: string): string | null {
  const index = approvals.findIndex((item) => item.toolCallId === resolvedId);
  if (index < 0) return null;
  return approvals[index + 1]?.toolCallId ?? approvals[index - 1]?.toolCallId ?? null;
}

/** Longest reason a person can give for a rejection; the agent reads it word for word. */
const REJECTION_REASON_MAX = 500;

async function sendDecision(toolCallId: string, decision: Decision, signal?: AbortSignal, reason?: string): Promise<void> {
  const id = encodeURIComponent(toolCallId);
  const res =
    decision === 'reject'
      ? await fetchWithTimeout(`/api/code-space/tool-calls/${id}/reject`, {
          signal,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // Only what the person typed: a rejection without a reason says nothing to the agent beyond that it was declined.
          body: JSON.stringify(reason?.trim() ? { reason: reason.trim() } : {}),
        })
      : await fetchWithTimeout(`/api/code-space/tool-calls/${id}/approve`, {
          signal,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope: decision }),
        });
  if (!res.ok) {
    const data = (await res.json().catch(() => ({}))) as { error?: string | { message?: string } };
    const message = typeof data.error === 'string' ? data.error : data.error?.message;
    throw new Error(message || `Decision failed (${res.status})`);
  }
}

/**
 * Approval gate for parked tool calls. Without it, approval-gated runs had no way to continue:
 * the runtime parked run_command or edit_file and waited until it timed out.
 *
 * One press, one decision (audit API-H2): a decision disarms the keyboard until the key is released,
 * and a decision already in flight blocks another. A held or repeated Enter, or a second press that lands
 * while the first request is still going, cannot approve the card that moved into focus.
 */
export function ToolApprovalCard({ approvals, onResolved }: ToolApprovalCardProps) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The reason a person has started typing for each card's rejection, by tool call. */
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const pendingFocusRef = useRef<{ resolvedId: string; nextId: string | null } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** Synchronous lock: state updates are too slow to stop a second keypress in the same tick. */
  const inFlightRef = useRef(false);
  /** Keyboard is armed again only after a key is released, so one press never counts twice. */
  const armedRef = useRef(true);
  const uid = useId();

  useEffect(() => () => abortRef.current?.abort(), []);

  // Once a card disappears, keyboard focus would fall back to <body>; move it to the next
  // actionable element (the next card, else the composer) so keyboard users keep their place.
  useEffect(() => {
    const pending = pendingFocusRef.current;
    if (!pending) return;
    if (approvals.some((item) => item.toolCallId === pending.resolvedId)) return;
    pendingFocusRef.current = null;
    if (pending.nextId) {
      itemRefs.current.get(pending.nextId)?.focus();
    } else {
      document.querySelector<HTMLElement>('[data-agent-composer] [contenteditable="true"]')?.focus();
    }
  }, [approvals]);

  if (!approvals.length) return null;

  const decide = async (toolCallId: string, decision: Decision, reason?: string) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    armedRef.current = false;
    setBusy(toolCallId);
    setError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await sendDecision(toolCallId, decision, controller.signal, reason);
      pendingFocusRef.current = { resolvedId: toolCallId, nextId: pickNextApprovalId(approvals, toolCallId) };
      onResolved(toolCallId);
    } catch (err) {
      if (isAbortError(err) && controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlightRef.current = false;
      setBusy(null);
    }
  };

  return (
    <section
      data-testid="tool-approval-card"
      aria-label="Actions waiting for your approval"
      aria-live="polite"
      onKeyUp={(event) => {
        if (event.key === 'Enter' || event.key === 'Escape') armedRef.current = true;
      }}
      className="shrink-0 rounded border border-warn bg-ink-900 p-3"
    >
      <div className="mb-2 flex items-center gap-2 text-[13px] text-warn">
        <ShieldAlert size={14} aria-hidden="true" />
        <span>{approvals.length === 1 ? 'Waiting for your approval' : `${approvals.length} actions waiting for approval`}</span>
      </div>
      <ul className="flex flex-col gap-3">
        {approvals.map((item, index) => {
          const disabled = busy !== null;
          const titleId = `${uid}-${index}-title`;
          const bodyId = `${uid}-${index}-body`;
          return (
            <li
              key={item.toolCallId}
              ref={(node) => {
                if (node) itemRefs.current.set(item.toolCallId, node);
                else itemRefs.current.delete(item.toolCallId);
              }}
              tabIndex={0}
              aria-labelledby={titleId}
              aria-describedby={bodyId}
              aria-keyshortcuts="Enter Escape"
              onKeyDown={(event) => {
                // Only the card itself: Enter on an inner button must keep activating that button.
                if (event.target !== event.currentTarget || busy !== null) return;
                if (event.key !== 'Enter' && event.key !== 'Escape') return;
                event.preventDefault();
                // A repeat from a held key, or a press before the last decision's key was released, does nothing.
                if (event.repeat || !armedRef.current || inFlightRef.current) return;
                void decide(item.toolCallId, event.key === 'Enter' ? 'once' : 'reject', reasons[item.toolCallId]);
              }}
              className="flex flex-col gap-2 rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <div className="text-xs text-ink-100">
                <span id={titleId} className="font-semibold">{item.tool}</span>
                {item.cwd && (
                  <p className="mt-1 text-[13px] text-ink-400">
                    In <code className="break-all text-ink-200">{item.cwd}</code>
                  </p>
                )}
                <pre
                  id={bodyId}
                  role="region"
                  aria-label="Full command or change"
                  tabIndex={0}
                  className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-ink-900 px-2 py-1 font-mono text-[13px] text-ink-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {item.target}
                </pre>
                {item.hiddenCharacters > 0 && (
                  <p role="note" className="mt-1 text-[13px] text-warn">
                    {item.hiddenCharacters === 1 ? 'One hidden or control character is' : `${item.hiddenCharacters} hidden or control characters are`} shown as an escape such as \u202E.
                  </p>
                )}
                {item.details.map((detail, detailIndex) => (
                  <details key={`${detail.label}-${detailIndex}`} open className="mt-1">
                    <summary className="cursor-pointer text-[13px] text-ink-400">{detail.label}</summary>
                    <pre
                      role="region"
                      aria-label={`Full text: ${detail.label}`}
                      tabIndex={0}
                      className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded bg-ink-900 px-2 py-1 font-mono text-[13px] text-ink-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
                    >
                      {detail.text}
                    </pre>
                  </details>
                ))}
                <p className="mt-1 text-[13px] text-ink-400">{item.reason}</p>
                {item.expiresAt ? (
                  <p className="mt-1 text-[13px] text-warn">
                    Declined automatically at {new Date(item.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} if you have not answered. The run then carries on without it.
                  </p>
                ) : null}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void decide(item.toolCallId, 'once')}
                  className="rounded bg-accent-cool px-2.5 py-1 text-xs font-medium text-on-accent hover:bg-accent-cool focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
                >
                  {busy === item.toolCallId ? 'Sending…' : 'Approve'}
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void decide(item.toolCallId, 'session')}
                  title="Also allow this exact action again for the rest of this run"
                  className="rounded border border-ink-700 px-2.5 py-1 text-xs text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
                >
                  Approve for this run
                </button>
                {item.suggestedRule ? (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => void decide(item.toolCallId, 'always')}
                    title={`Saves the rule ${item.suggestedRule} for this project. You can change it later.`}
                    className="rounded border border-ink-700 px-2.5 py-1 text-xs text-ink-200 hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
                  >
                    Always allow in this project
                  </button>
                ) : null}
                <input
                  type="text"
                  value={reasons[item.toolCallId] ?? ''}
                  onChange={(event) => setReasons((current) => ({ ...current, [item.toolCallId]: event.target.value.slice(0, REJECTION_REASON_MAX) }))}
                  disabled={disabled}
                  aria-label={`Why you are rejecting ${item.tool} (optional)`}
                  placeholder="Why not? Optional: the agent reads it"
                  className="min-w-[12rem] flex-1 rounded border border-ink-700 bg-ink-900 px-2 py-1 text-[13px] text-ink-100 placeholder:text-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
                />
                <button
                  type="button"
                  disabled={disabled}
                  onClick={() => void decide(item.toolCallId, 'reject', reasons[item.toolCallId])}
                  className="rounded border border-ink-700 px-2.5 py-1 text-xs text-danger hover:bg-ink-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
                >
                  Reject
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {error && (
        <p role="alert" className="mt-2 text-[13px] text-danger">
          {error}
        </p>
      )}
    </section>
  );
}

'use client';

import React, { useEffect, useId, useRef, useState } from 'react';
import { Check, CheckCheck, ChevronDown, Hand, MonitorPlay, Settings2, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { Button, IconButton, Menu } from '@/components/ui';
import { ServerQuestionForm } from './ServerQuestionForm';
import { MacSetupDialog } from '@/components/settings/MacSetupDialog';
import { folderQuestion, plainQuestionFor } from '@/lib/code-space/approvalKinds';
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

async function sendDecision(toolCallId: string, decision: Decision, signal?: AbortSignal, reason?: string, values?: Record<string, unknown>): Promise<void> {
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
          body: JSON.stringify(values ? { scope: decision, values } : { scope: decision }),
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
  /** What a person has typed about why, by tool call. Its presence is what opens the box. */
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const pendingFocusRef = useRef<{ resolvedId: string; nextId: string | null } | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  /** Synchronous lock: state updates are too slow to stop a second keypress in the same tick. */
  const inFlightRef = useRef(false);
  /** Keyboard is armed again only after a key is released, so one press never counts twice. */
  const armedRef = useRef(true);
  /** The approval whose Mac permissions are being set up. */
  const [settingUp, setSettingUp] = useState<string | null>(null);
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

  const decide = async (toolCallId: string, decision: Decision, reason?: string, values?: Record<string, unknown>) => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    armedRef.current = false;
    setBusy(toolCallId);
    setError(null);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await sendDecision(toolCallId, decision, controller.signal, reason, values);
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
      className="max-h-[60dvh] overflow-y-auto rounded-xl border border-warn/60 bg-ink-850 p-3 text-[13px] leading-5"
    >
      <ul className="divide-y divide-ink-700">
        {approvals.map((item, index) => {
          const disabled = busy !== null;
          const titleId = `${uid}-${index}-title`;
          const bodyId = `${uid}-${index}-body`;
          const declining = reasons[item.toolCallId] !== undefined;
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
                // Only the card itself: Enter on an inner button must keep activating that button. A question is answered in its form, never by a key.
                if (event.target !== event.currentTarget || busy !== null || item.question) return;
                if (event.key !== 'Enter' && event.key !== 'Escape') return;
                event.preventDefault();
                // A repeat from a held key, or a press before the last decision's key was released, does nothing.
                if (event.repeat || !armedRef.current || inFlightRef.current) return;
                // Escape declines the same way the Decline button does: it opens the reason step, so nothing is refused unseen.
                if (event.key === 'Escape') return setReasons((current) => ({ ...current, [item.toolCallId]: current[item.toolCallId] ?? '' }));
                if (item.setup) return setSettingUp(item.toolCallId);
                if (item.yours) return showScreen();
                void decide(item.toolCallId, 'once');
              }}
              className="grid gap-2 rounded-md py-3 first:pt-0 last:pb-0"
            >
              <p className="flex items-start gap-2">
                {item.yours ? <Hand size={16} aria-hidden className="mt-0.5 shrink-0 text-accent-warm" /> : <ShieldAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-warn" />}
                <span className="min-w-0">
                  <span id={titleId} className="block font-semibold text-ink-100">{item.question ? `“${item.question.server}” asks you something` : item.yours ? 'Your turn on the live screen' : item.setup ? (item.setup === 'screen' ? 'Let the agent see app windows?' : 'Let the agent use apps on this Mac?') : folderQuestion(item.tool)?.title ?? plainQuestionFor(item.tool) ?? QUESTION[item.tool] ?? `Let the agent use ${item.tool.replace(/_/g, ' ')}?`}</span>
                  <span className="block whitespace-pre-line break-words text-ink-400">{item.reason}</span>
                </span>
              </p>
              {item.question ? (
                <div id={bodyId}>
                  <ServerQuestionForm question={item.question} disabled={busy !== null} onSend={(values) => void decide(item.toolCallId, 'once', undefined, values)} onDecline={() => void decide(item.toolCallId, 'reject')} />
                </div>
              ) : (
                <pre id={bodyId} role="region" aria-label="Full command or change" tabIndex={0} className={`max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-ink-950 px-3 py-2 text-ink-100 ${PLAIN_WORDS.has(item.tool) ? 'break-words font-sans text-sm' : 'break-all font-mono'}`}>
                  {item.target}
                </pre>
              )}
              {item.cwd && !item.question && !folderQuestion(item.tool) && !PLAIN_WORDS.has(item.tool) && <p className="break-all text-ink-400">In {item.cwd}</p>}
              {item.hiddenCharacters > 0 && (
                <p role="note" className="text-warn">
                  {item.hiddenCharacters === 1 ? 'One hidden or control character is' : `${item.hiddenCharacters} hidden or control characters are`} shown as an escape such as \u202E.
                </p>
              )}
              {!item.question && item.details.map((detail, detailIndex) => (
                <details key={`${detail.label}-${detailIndex}`} open>
                  <summary className="cursor-pointer text-ink-400">{detail.label}</summary>
                  <pre role="region" aria-label={`Full text: ${detail.label}`} tabIndex={0} className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md bg-ink-950 px-3 py-2 font-mono text-ink-200">
                    {detail.text}
                  </pre>
                </details>
              ))}
              {item.expiresAt ? (
                <p className="text-warn">Declined automatically at {new Date(item.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} if you have not answered. The run then carries on without it.</p>
              ) : null}
              {item.question ? null : declining ? (
                <form
                  className="flex items-center gap-1"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void decide(item.toolCallId, 'reject', reasons[item.toolCallId]);
                  }}
                >
                  <input
                    autoFocus
                    type="text"
                    value={reasons[item.toolCallId]}
                    onChange={(event) => setReasons((current) => ({ ...current, [item.toolCallId]: event.target.value.slice(0, REJECTION_REASON_MAX) }))}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setReasons(({ [item.toolCallId]: _dropped, ...rest }) => rest);
                    }}
                    disabled={disabled}
                    aria-label="Why not? The agent reads it. You can leave it blank."
                    placeholder="Why not? You can leave this blank"
                    className="h-9 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-950 px-3 text-ink-100 placeholder:text-ink-500"
                  />
                  <Button type="submit" icon={X} tone="stop" filled busy={busy === item.toolCallId} disabled={disabled}>Decline</Button>
                </form>
              ) : (
                <div className="flex items-center gap-1">
                  {item.yours && <IconButton icon={MonitorPlay} label="Open the screen" tip="Open the screen" tone="go" onClick={showScreen} />}
                  {item.setup
                    ? <Button icon={Settings2} tone="go" filled busy={busy === item.toolCallId} disabled={disabled} onClick={() => setSettingUp(item.toolCallId)}>Set up</Button>
                    : <Button icon={Check} tone="good" filled={!item.yours} busy={busy === item.toolCallId} disabled={disabled} onClick={() => void decide(item.toolCallId, 'once')}>{item.yours ? 'Mark done' : folderQuestion(item.tool)?.go ?? 'Allow once'}</Button>}
                  {!item.yours && !folderQuestion(item.tool) && (!item.everyTime || item.site) && <Menu
                    label="Allow for longer"
                    side="top"
                    align="start"
                    width={300}
                    items={[
                      { id: 'session', label: item.site ? `Allow ${item.site} for this run` : 'Allow for this run', hint: item.site ? 'It clicks and types there without asking. Sending, buying, deleting and posting still ask.' : 'This exact action, until the run ends', icon: CheckCheck, tone: 'good', onSelect: () => void decide(item.toolCallId, 'session') },
                      ...(item.suggestedRule ? [{ id: 'always', label: 'Always allow in this project', hint: `Saves the rule ${item.suggestedRule}`, icon: ShieldCheck, tone: 'warn' as const, onSelect: () => void decide(item.toolCallId, 'always') }] : []),
                    ]}
                    trigger={(props) => <IconButton {...props} icon={ChevronDown} label="Allow for longer" disabled={disabled} />}
                  />}
                  <span className="flex-1" />
                  <IconButton icon={X} label={item.yours ? 'Skip' : 'Decline'} tone="stop" disabled={disabled} onClick={() => item.yours ? void decide(item.toolCallId, 'reject') : setReasons((current) => ({ ...current, [item.toolCallId]: '' }))} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {error && <p role="alert" className="mt-2 text-danger">{error}</p>}
      {approvals.some((item) => item.toolCallId === settingUp) && (
        <MacSetupDialog
          need={approvals.find((item) => item.toolCallId === settingUp)!.setup}
          onClose={() => setSettingUp(null)}
          onDone={() => {
            const id = settingUp!;
            setSettingUp(null);
            armedRef.current = true;
            void decide(id, 'once');
          }}
        />
      )}
    </section>
  );
}

/** The workspace listens for this and shows its Screen tab. */
const showScreen = () => void window.dispatchEvent(new Event('codoptic:show-screen'));

/** The question in words, for the actions people are asked about most. */
/** Actions outside the project, asked in words: no command to show, and the project's folder says nothing. */
const PLAIN_WORDS = new Set(['user_browser', 'computer']);
const QUESTION: Record<string, string> = {
  run_command: 'Run this command?',
  edit_file: 'Change this file?',
  create_files: 'Create these files?',
  user_browser: 'Do this in your browser?',
  computer: 'Do this on your Mac?',
  delete_file: 'Delete this file?',
  propose_memory_update: 'Remember this for later runs?',
};

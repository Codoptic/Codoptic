'use client';

import Link from 'next/link';
import { ToolApprovalCard } from '@/components/code-space/ToolApprovalCard';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Check, X } from 'lucide-react';
import { Button, Dialog, IconButton } from '@/components/ui';
import { ALREADY_ANSWERED, COULD_NOT_DISMISS, COULD_NOT_LOAD, COULD_NOT_SEND, EMPTY_NOTE, GONE, GROUP_ORDER, GROUP_TITLE, NO_LONGER_WAITING, sinceLine } from '@/lib/needsYou/format';
import type { NeedGroup, NeedItem, NeedsYouView } from '@/lib/needsYou/types';

/** The changed event asks every open list to read again: after an answer, a dismissal, or on a timer. */
export const NEEDS_CHANGED = 'needs-you:changed';
export const announceNeedsChanged = () => window.dispatchEvent(new Event(NEEDS_CHANGED));

const EMPTY: NeedsYouView = { groups: { waiting: [], ready: [], wrong: [] }, count: 0, unreadable: [] };

/** The list, grouped, as a dialog from the menu and as the Needs you page. Approve or decline here where the tool call allows it; otherwise open the exact spot. */
export function NeedsYouPanel({ onClose }: { onClose: () => void }) {
  return (
    <Dialog title="Needs you" onClose={onClose} width={640}>
      <NeedsYouBody onOpen={onClose} />
      <p className="mt-4 text-[13px] text-ink-400"><Link href="/needs-you" onClick={onClose} className="text-accent underline underline-offset-4">Open as a page</Link></p>
    </Dialog>
  );
}

/** The Needs you list itself. `onOpen` runs when a row's Open link is followed (the dialog closes then). */
export function NeedsYouBody({ onOpen }: { onOpen?: () => void }) {
  const [view, setView] = useState<NeedsYouView | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [status, setStatus] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const focusNext = useRef<number | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/needs-you', { cache: 'no-store' }).catch(() => null);
    if (!res?.ok) { setFailed(true); return; }
    try {
      setView((await res.json()) as NeedsYouView);
      setNow(Date.now());
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    window.addEventListener(NEEDS_CHANGED, load);
    return () => window.removeEventListener(NEEDS_CHANGED, load);
  }, [load]);

  // After a row leaves, focus moves to the next one, or the one before it, so the keyboard keeps its place.
  useEffect(() => {
    if (focusNext.current === null) return;
    const rows = rootRef.current?.querySelectorAll<HTMLElement>('[data-need-row]') ?? [];
    const target = rows[Math.min(focusNext.current, rows.length - 1)];
    focusNext.current = null;
    target?.querySelector<HTMLElement>('button, a')?.focus();
  }, [view]);

  const leave = (item: NeedItem, text: string) => {
    if (view) {
      const rows = GROUP_ORDER.flatMap((group) => view.groups[group]);
      focusNext.current = rows.findIndex((row) => row.id === item.id);
    }
    setStatus(text);
    setProblem(null);
    setView((current) => {
      if (!current) return current;
      const groups = Object.fromEntries(GROUP_ORDER.map((group) => [group, current.groups[group].filter((row) => row.id !== item.id)])) as Record<NeedGroup, NeedItem[]>;
      return { groups, count: GROUP_ORDER.reduce((sum, group) => sum + groups[group].length, 0), unreadable: current.unreadable };
    });
    announceNeedsChanged();
  };

  const answer = async (item: NeedItem, decision: 'approve' | 'decline') => {
    if (!item.decide) return;
    const id = encodeURIComponent(item.decide.toolCallId);
    const res = await fetch(`/api/code-space/tool-calls/${id}/${decision === 'approve' ? 'approve' : 'reject'}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decision === 'approve' ? { scope: 'once' } : {}),
    }).catch(() => null);
    if (res?.ok) return leave(item, decision === 'approve' ? 'Approved.' : 'Declined.');
    // Only the server's 409 means it was answered elsewhere. Anything else (no network, a 500) keeps the row.
    if (res?.status === 409) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      leave(item, body?.error?.includes('already answered') ? ALREADY_ANSWERED : NO_LONGER_WAITING);
      await load();
      return;
    }
    setProblem(COULD_NOT_SEND);
  };

  // The same yes as the Issues tab, in place: the server checks the run is ready (or the break is still there) before it acts.
  const chooseDelivery = async (item: NeedItem, choice: 'review' | 'draft' | 'fix') => {
    const answers = item.answers;
    if (!answers) return;
    const res = await fetch('/api/needs-you/delivery', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectRoot: answers.projectRoot, key: answers.key, choice }),
    }).catch(() => null);
    if (res?.ok) return leave(item, choice === 'fix' ? 'Fix started.' : choice === 'draft' ? 'Opened as a draft.' : 'Opened for review.');
    if (res?.status === 409) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      leave(item, body?.error ?? GONE);
      await load();
      return;
    }
    setProblem(COULD_NOT_SEND);
  };

  // Approve or Resume a saved workflow run in place. The server names the run's step and key from its own record.
  const resumeRun = async (item: NeedItem) => {
    if (!item.resume || !item.runId) return;
    const res = await fetch('/api/code-space/workflow-runs/resume', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId: item.runId, ...(item.resume.approve ? { approve: item.resume.approve } : {}) }),
    }).catch(() => null);
    if (res?.ok) return leave(item, 'Carrying on the workflow run.');
    // Say why not, then read the list again: a run that has gone on by itself leaves the list.
    const body = res ? ((await res.json().catch(() => null)) as { reason?: string } | null) : null;
    setProblem(body?.reason ?? COULD_NOT_SEND);
    await load();
  };

  const dismissItem = async (item: NeedItem) => {
    const res = await fetch('/api/needs-you/dismiss', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: item.id }) }).catch(() => null);
    if (res?.ok) return leave(item, 'Dismissed.');
    if (res?.status === 409) {
      leave(item, GONE);
      await load();
      return;
    }
    setProblem(COULD_NOT_DISMISS);
  };

  const list = view ?? EMPTY;
  const empty = list.count === 0;

  return (
    <div ref={rootRef} className="space-y-6">
      {view && !empty && <p className="text-[13px] text-ink-400">{list.count} waiting for you</p>}
        {view && view.unreadable.length > 0 && <p className="rounded-lg border border-warn/40 px-3 py-2 text-[13px] leading-5 text-ink-300">Could not read {view.unreadable.join(', ')} just now. The rest is shown.</p>}
        {status && <p role="status" aria-live="polite" className="rounded-lg bg-ink-800 px-3 py-2 text-[15px] leading-6 text-ink-100">{status}</p>}
        {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
        {failed && <div role="alert" className="flex flex-wrap items-center gap-3 py-2 text-[15px] text-ink-200"><p>{COULD_NOT_LOAD}</p><Button onClick={() => void load()}>Try again</Button></div>}
        {view && empty && <p className="py-8 text-center text-[15px] text-ink-300">{EMPTY_NOTE}</p>}
        {!view && !failed && <p className="py-8 text-center text-[15px] text-ink-400">Loading</p>}
        {GROUP_ORDER.map((group) => list.groups[group].length > 0 && (
          <section key={group} aria-label={GROUP_TITLE[group]} className="space-y-2">
            <h3 className={`text-[13px] font-semibold uppercase tracking-wide ${group === 'wrong' ? 'text-warn' : 'text-ink-400'}`}>{GROUP_TITLE[group]}</h3>
            <ul className="space-y-2">
              {list.groups[group].map((item) => (
                <li key={item.id} data-need-row className="rounded-xl border border-ink-700 bg-ink-900 p-3">
                  <p className="text-[13px] leading-5 text-ink-400">{item.who}</p>
                  {/* A card says its own question. */}
                  {!item.card && <p className="break-words text-[15px] leading-6 text-ink-100">{item.what}</p>}
                  <p className="text-[13px] leading-5 text-ink-400">{sinceLine(group, item.since, now)}</p>
                  {item.card && <div className="mt-2"><ToolApprovalCard approvals={[item.card]} onResolved={() => leave(item, 'Answered.')} /></div>}
                  <div className="mt-2 flex items-center gap-1">
                    {item.answers?.choices.map((choice) => (
                      <Button key={choice} tone="go" filled={choice !== 'draft'} onClick={() => void chooseDelivery(item, choice)}>
                        {choice === 'review' ? 'Open for review' : choice === 'draft' ? 'Open as draft' : 'Start a fix'}
                      </Button>
                    ))}
                    {item.resume && (
                      <Button aria-label={item.resume.approve ? 'Approve and run' : 'Resume'} tone="go" filled onClick={() => void resumeRun(item)}>
                        {item.resume.approve ? 'Approve and run' : 'Resume'}
                      </Button>
                    )}
                    {item.decide && !item.risky && !item.card && <>
                      <IconButton icon={Check} label="Approve once" tip="Approve once" tone="go" filled onClick={() => void answer(item, 'approve')} />
                      <IconButton icon={X} label="Decline" tip="Decline" onClick={() => void answer(item, 'decline')} />
                    </>}
                    {!item.card && <Link href={item.href} onClick={onOpen} className="inline-flex h-11 items-center gap-1 rounded-lg px-3 text-[15px] font-medium text-accent hover:bg-ink-800">
                      Open<ArrowUpRight size={18} aria-hidden />
                    </Link>}
                    {item.dismissable && <IconButton icon={X} label={`Dismiss: ${item.what}`} tip="Dismiss" className="ml-auto" onClick={() => void dismissItem(item)} />}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
    </div>
  );
}

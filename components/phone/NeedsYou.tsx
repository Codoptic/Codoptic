'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { Button, Dialog, IconButton } from '@/components/ui';
import { COULD_NOT_DISMISS, COULD_NOT_LOAD, COULD_NOT_SEND, EMPTY_NOTE, GONE, GROUP_ORDER, GROUP_TITLE, sinceLine } from '@/lib/needsYou/format';
import type { NeedItem, NeedsYouView } from '@/lib/needsYou/types';
import type { HomeView, NeedView } from '@/lib/remote/types';
import { useNow } from './parts';
import { NeedAnswer } from './NeedAnswer';
import { WorkflowSheet } from './WorkflowSheet';

const EMPTY: NeedsYouView = { groups: { waiting: [], ready: [], wrong: [] }, count: 0, unreadable: [] };

/** The row under Sessions that says how many things wait, and opens the list. Reads again when the home view changes. */
export function NeedsYouLink({ refreshKey, onOpen }: { refreshKey: unknown; onOpen: () => void }) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    fetch('/api/phone/needs', { cache: 'no-store' }).then((res) => (res.ok ? (res.json() as Promise<NeedsYouView>) : null)).then((value) => { if (alive && value) setCount(value.count); }).catch(() => undefined);
    return () => { alive = false; };
  }, [refreshKey]);
  if (count === 0) return null;
  return (
    <button type="button" onClick={onOpen} className="mb-5 flex min-h-11 w-full items-center justify-between gap-3 rounded-xl border border-ink-700 bg-ink-900 px-4 text-left text-[15px] font-semibold text-ink-100">
      Needs you
      <span className="flex items-center gap-2 text-warn">{count} waiting<ChevronRight size={18} aria-hidden /></span>
    </button>
  );
}

export interface NeedsYouSheetProps {
  home: HomeView | null;
  onClose: () => void;
  /** An approval or question the phone can answer in place: the same sheet the Sessions list opens. */
  onDecide: (need: NeedView) => void;
  onOpenRun: (runId: string) => void;
  onOpenTic: (ticId?: string) => void;
  onOpenReview: (id: string) => void;
  onOpenReports: () => void;
}

/** Everything waiting for the person, grouped. Answering in place reuses the decision sheets; the rest opens at the spot. */
export function NeedsYouSheet({ home, onClose, onDecide, onOpenRun, onOpenTic, onOpenReview, onOpenReports }: NeedsYouSheetProps) {
  const now = useNow(1_000);
  const [view, setView] = useState<NeedsYouView | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const focusAt = useRef<number | null>(null);
  // A saved workflow run opened from its row: its steps, on the phone, with a way on to the conversation.
  const [workflowRun, setWorkflowRun] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetch('/api/phone/needs', { cache: 'no-store' }).catch(() => null);
    if (!res?.ok) { setFailed(true); return; }
    try {
      setView((await res.json()) as NeedsYouView);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  // Reads again when the home view changes, so an answer given elsewhere drops out at once.
  useEffect(() => { void load(); }, [load, home]);

  useEffect(() => {
    if (focusAt.current === null) return;
    const rows = rootRef.current?.querySelectorAll<HTMLElement>('[data-need-row]') ?? [];
    const target = rows[Math.min(focusAt.current, rows.length - 1)];
    focusAt.current = null;
    target?.querySelector<HTMLElement>('button')?.focus();
  }, [view]);

  const leave = (item: NeedItem, text: string) => {
    if (view) focusAt.current = GROUP_ORDER.flatMap((group) => view.groups[group]).findIndex((row) => row.id === item.id);
    setStatus(text);
    setProblem(null);
    setView((current) => {
      if (!current) return current;
      const groups = Object.fromEntries(GROUP_ORDER.map((group) => [group, current.groups[group].filter((row) => row.id !== item.id)])) as NeedsYouView['groups'];
      return { groups, count: GROUP_ORDER.reduce((sum, group) => sum + groups[group].length, 0), unreadable: current.unreadable };
    });
  };

  const open = (item: NeedItem) => {
    // A private Tic chat has nothing to open on the phone: the line only says it waits on the Mac.
    if (item.kind === 'tic_private') return;
    if (item.kind.startsWith('workflow_') && item.runId) return setWorkflowRun(item.runId);
    if (item.kind === 'tic_approval' || item.kind === 'tic_question') {
      onClose();
      return onOpenTic(item.ticId);
    }
    if (item.reviewId) {
      onClose();
      return onOpenReview(item.reviewId);
    }
    if (item.kind === 'report_plan' || item.kind === 'report_stopped') return onOpenReports();
    // An approval or a question the phone answers in place: the same decision sheet, from the home view. Its id there is the tool call's, or the run's for a question.
    const homeId = item.kind === 'approval' ? item.id.slice('approval:'.length) : item.id;
    const need = home?.needs.find((candidate) => candidate.id === homeId);
    if (need && (item.kind === 'approval' || item.kind === 'question')) {
      onClose();
      return onDecide(need);
    }
    if (item.runId) {
      onClose();
      onOpenRun(item.runId);
    }
  };

  // Approve or Resume a saved workflow run in place. The server names the run's step and key from its own record.
  const resumeRun = async (item: NeedItem) => {
    if (!item.resume || !item.runId) return;
    const res = await fetch('/api/phone/workflow-runs/resume', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ runId: item.runId, ...(item.resume.approve ? { approve: item.resume.approve } : {}) }) }).catch(() => null);
    if (res?.ok) return leave(item, 'Carrying on the workflow run.');
    // Say why not, then read the list again: a run that has gone on by itself leaves the list.
    const body = res ? ((await res.json().catch(() => null)) as { reason?: string } | null) : null;
    setProblem(body?.reason ?? COULD_NOT_SEND);
    await load();
  };

  const dismissItem = async (item: NeedItem) => {
    const res = await fetch('/api/phone/needs/dismiss', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: item.id }) }).catch(() => null);
    if (res?.ok) {
      if (view) focusAt.current = GROUP_ORDER.flatMap((group) => view.groups[group]).findIndex((row) => row.id === item.id);
      setStatus('Dismissed.');
      setProblem(null);
      setView((await res.json()) as NeedsYouView);
      return;
    }
    // Only the server's 409 means the item has gone. Anything else keeps the row and says it could not be dismissed.
    if (res?.status === 409) {
      leave(item, GONE);
      await load();
      return;
    }
    setProblem(COULD_NOT_DISMISS);
  };

  const list = view ?? EMPTY;
  const empty = view !== null && list.count === 0;

  return (
    <>
    <Dialog title="Needs you" description={view && !empty ? `${list.count} waiting for you` : undefined} onClose={onClose} width={560}>
      <div ref={rootRef} className="space-y-6">
        {view && view.unreadable.length > 0 && <p className="rounded-lg border border-warn/40 px-3 py-2 text-[13px] leading-5 text-ink-300">Could not read {view.unreadable.join(', ')} just now. The rest is shown.</p>}
        {status && <p role="status" aria-live="polite" className="rounded-lg bg-ink-800 px-3 py-2 text-[15px] leading-6 text-ink-100">{status}</p>}
        {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
        {failed && <div role="alert" className="flex flex-wrap items-center gap-3 py-2 text-[15px] leading-6 text-ink-200"><p>{COULD_NOT_LOAD}</p><Button onClick={() => void load()}>Try again</Button></div>}
        {empty && <p className="py-8 text-center text-[15px] leading-6 text-ink-300">{EMPTY_NOTE}</p>}
        {!view && !failed && <p className="py-8 text-center text-[15px] leading-6 text-ink-400">Loading</p>}
        {GROUP_ORDER.map((group) => list.groups[group].length > 0 && (
          <section key={group} aria-label={GROUP_TITLE[group]} className="space-y-2">
            <h3 className={`text-[13px] font-semibold uppercase tracking-wide ${group === 'wrong' ? 'text-warn' : 'text-ink-400'}`}>{GROUP_TITLE[group]}</h3>
            <ul className="space-y-2">
              {list.groups[group].map((item) => (
                <li key={item.id} data-need-row className="space-y-1 rounded-xl border border-ink-700 bg-ink-900 p-3">
                  <p className="text-[13px] leading-5 text-ink-400">{item.who}</p>
                  <p className="break-words text-[15px] leading-6 text-ink-100">{item.what}</p>
                  <p className="text-[13px] leading-5 text-ink-400">{sinceLine(group, item.since, now)}</p>
                  <NeedAnswer item={item} onDetails={() => open(item)} onLeave={leave} onReload={() => void load()} />
                  <div className="flex items-center gap-1 pt-1">
                    {item.resume && <button type="button" onClick={() => void resumeRun(item)} className="min-h-11 rounded-lg px-3 text-[15px] font-semibold text-accent">
                      {item.resume.approve ? 'Approve and run' : 'Resume'}
                    </button>}
                    {/* A risky approval's full details open from its own answer row. Elsewhere a row opens where it is asked. */}
                    {item.kind !== 'tic_private' && !(item.decide && item.risky) && <button type="button" onClick={() => open(item)} className="min-h-11 rounded-lg px-3 text-[15px] font-semibold text-accent">
                      {item.kind === 'approval' || item.kind === 'question' ? (item.decide?.fingerprint || item.ask ? 'See details' : 'Answer') : 'Open'}
                    </button>}
                    {item.dismissable && <IconButton icon={X} label={`Dismiss: ${item.what}`} tip="Dismiss" className="!h-11 !w-11 ml-auto" onClick={() => void dismissItem(item)} />}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
    {workflowRun && (
      <WorkflowSheet
        runId={workflowRun}
        onClose={() => setWorkflowRun(null)}
        onOpenConversation={() => {
          onClose();
          onOpenRun(workflowRun);
        }}
      />
    )}
    </>
  );
}

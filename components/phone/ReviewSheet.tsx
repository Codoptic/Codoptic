'use client';

import { Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button, Dialog, IconButton } from '@/components/ui';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import { Waiting, Words } from './parts';

export interface PhoneFinding {
  title: string;
  problem: string;
  severity: 'high' | 'medium' | 'low';
  file: string;
  line: number;
  suggestion?: string;
  ruling: 'real' | 'dismissed' | 'unchecked';
  reason?: string;
  unticked?: boolean;
  fixStatus?: 'fixed' | 'not_fixed' | 'already_fine';
  fixReason?: string;
  evidence?: string;
  dismissed?: { reason: string; at: number };
  change?: 'new' | 'still';
}

const FIX_LABEL = { fixed: 'Fixed', not_fixed: 'Not fixed', already_fine: 'Already fine' } as const;

export interface PhoneAuditPart { id: string; name: string; state: 'waiting' | 'working' | 'done' | 'failed'; files: number; note?: string }

export interface PhoneReview {
  id: string;
  projectName: string;
  title: string;
  state: 'working' | 'done' | 'failed' | 'stopped';
  stage: string;
  files: string[];
  notReviewed: string[];
  reviewers: { asked: number; answered: number };
  findings: PhoneFinding[];
  error?: string;
  fix?: { state: 'working' | 'done' | 'failed'; error?: string; indexes: number[] };
  audit?: { scope: string[]; parts: PhoneAuditPart[]; notLookedAt: string[]; gone: Array<{ key: string; title: string; file: string; severity: 'high' | 'medium' | 'low' }> };
}

const PART_LABEL = { waiting: 'waiting', working: 'checking', done: 'checked', failed: 'did not finish' } as const;

/** One review: its findings once the checker has ruled, and Stop while it is still running. */
export function ReviewSheet({ id, onClose }: { id: string; onClose: () => void }) {
  const [review, setReview] = useState<PhoneReview | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    const answer = await fetch(`/api/phone/reviews/${encodeURIComponent(id)}`).catch(() => null);
    const body = answer?.ok ? await answer.json().catch(() => null) as { review?: PhoneReview } | null : null;
    if (!body?.review) return setProblem('The review could not be read.');
    setProblem(null);
    setReview(body.review);
  }, [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (review?.state !== 'working') return;
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 1_000);
    return () => clearInterval(timer);
  }, [load, review?.state]);
  const progress = review ? `${review.stage}:${review.reviewers.answered}:${review.findings.length}` : '';
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (review?.state !== 'working') return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [review?.state, progress]);
  const stop = async () => {
    await fetch(`/api/phone/reviews/${encodeURIComponent(id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ stop: true }) }).catch(() => null);
    await load();
  };
  // Each finding keeps its place in the review's list, which is how the Mac is told which one a tick means.
  const shown = review?.findings.map((finding, index) => ({ finding, index })).filter((item) => item.finding.ruling !== 'dismissed' && !item.finding.dismissed) ?? [];
  const hidden = review?.findings.map((finding, index) => ({ finding, index })).filter((item) => item.finding.dismissed) ?? [];
  const ruledOut = review?.findings.filter((finding) => finding.ruling === 'dismissed') ?? [];
  const [dismissing, setDismissing] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const fixing = review?.fix?.state === 'working';
  const toFix = review?.findings.filter((finding) => finding.ruling === 'real' && !finding.unticked && !finding.fixStatus).length ?? 0;
  const send = async (body: Record<string, unknown>) => {
    const answer = await fetch(`/api/phone/reviews/${encodeURIComponent(id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    if (!answer?.ok) setProblem((await answer?.json().catch(() => null) as { error?: string } | null)?.error ?? 'That did not go through.');
    else setProblem(null);
    await load();
  };
  // Fix and Carry on start work on the Mac. A second tap before the first answer comes back must not start it twice.
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const sendOnce = async (body: Record<string, unknown>) => {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    try {
      await send(body);
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };
  // The first tap on Delete only asks; the second, on the same spot, deletes (as on the Mac).
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <Dialog title="Review" description={review ? `${review.title} · ${review.projectName}` : undefined} onClose={onClose} actions={review?.state === 'working' ? <IconButton icon={Square} label="Stop review" tip="Stop this review" tone="stop" onClick={() => void stop()} /> : undefined}>
      {problem && <p role="alert" className="text-danger">{problem}</p>}
      {!review && !problem && <Waiting what="The review" onRetry={() => void load()} />}
      {review && (
        <div className="space-y-3">
          <p role="status" className="text-sm text-ink-400">{review.state === 'working' ? review.stage : review.state === 'done' ? 'Finished' : review.state === 'stopped' ? 'Stopped' : 'Failed'} · {review.reviewers.answered} of {review.reviewers.asked} reviewers answered · {review.files.length} {review.files.length === 1 ? 'file' : 'files'}</p>
          {review.state === 'working' && takingAWhile && <p role="status" className="text-sm text-ink-400">The model is taking a while. You can stop it.</p>}
          {review.error && <p className="text-sm text-danger">{review.error}</p>}
          {review.notReviewed.length > 0 && <p className="text-sm text-warn">Too large to review: {review.notReviewed.join(', ')}</p>}
          {review.audit && (
            <ul className="space-y-0.5 text-[13px] text-ink-400">
              {review.audit.parts.map((part) => <li key={part.id}>{part.name}: {part.state === 'working' && review.state !== 'working' ? 'not finished' : PART_LABEL[part.state]}{part.note && <span className="text-warn"> ({part.note})</span>}</li>)}
            </ul>
          )}
          {review.audit && (review.state === 'stopped' || review.state === 'failed') && (
            <Button tone="go" filled busy={sending} onClick={() => void sendOnce({ resume: true })}>Carry on</Button>
          )}
          {shown.length > 0 && (
            <ul className="divide-y divide-ink-700 border-y border-ink-700">
              {shown.map(({ finding, index }) => (
                <li key={`${finding.file}:${finding.line}:${index}`} className="py-3">
                  <div className="flex items-start gap-3 text-base text-ink-100">
                    {review.state === 'done' && !fixing && finding.ruling === 'real' && !finding.fixStatus && (
                      <label className="inline-flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center gap-2 text-sm text-ink-300">
                        <input type="checkbox" checked={!finding.unticked} onChange={(event) => void send({ finding: index, ticked: event.target.checked })} className="h-5 w-5 accent-accent-cool" />
                        Fix
                      </label>
                    )}
                    <div className="min-w-0 flex-1"><span className={finding.severity === 'high' ? 'font-semibold text-warn' : 'font-semibold'}>{finding.severity}</span> · <Words text={finding.title} />{finding.ruling === 'unchecked' && <span className="text-ink-400"> (not checked)</span>}{finding.fixStatus && <span className={finding.fixStatus === 'not_fixed' ? 'font-semibold text-warn' : 'font-semibold text-accent-cool'}> · {FIX_LABEL[finding.fixStatus]}</span>}{finding.change && <span className="text-ink-400"> · {finding.change === 'new' ? 'New' : 'Still there'}</span>}{finding.dismissed && <span className="text-ink-400"> · Dismissed</span>}</div>
                  </div>
                  {finding.evidence && <pre className="mt-1 overflow-x-auto rounded-md bg-ink-900 p-2 font-mono text-[12px] text-ink-300">{finding.evidence}</pre>}
                  {finding.dismissed && <div className="mt-1 text-sm text-ink-400"><span>Dismissed: </span>{finding.dismissed.reason}</div>}
                  {review.audit && review.state === 'done' && !finding.dismissed && (
                    dismissing === index ? (
                      <form className="mt-2 flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (reason.trim()) { setDismissing(null); setReason(''); void send({ dismiss: index, reason: reason.trim() }); } }}>
                        <label className="sr-only" htmlFor={`phone-dismiss-${index}`}>Why it is dismissed</label>
                        <input id={`phone-dismiss-${index}`} className="min-h-11 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 text-base text-ink-100" placeholder="Why it is not a problem" value={reason} onChange={(event) => setReason(event.target.value)} />
                        <Button tone="go" filled type="submit" disabled={!reason.trim()}>Dismiss</Button>
                      </form>
                    ) : (
                      <button type="button" onClick={() => setDismissing(index)} className="mt-1 min-h-11 rounded-md px-2 text-sm text-ink-400">Dismiss</button>
                    )
                  )}
                  <p className="font-mono text-[13px] text-ink-400">{finding.file}:{finding.line}</p>
                  <div className="mt-1 text-sm text-ink-200"><Words text={finding.problem} /></div>
                  {finding.suggestion && <div className="mt-1 text-sm text-ink-400"><span>Suggested: </span><Words text={finding.suggestion} /></div>}
                  {finding.reason && <div className="mt-1 text-sm text-ink-400"><span>Checker: </span><Words text={finding.reason} /></div>}
                  {finding.fixReason && <div className="mt-1 text-sm text-ink-400"><span>Fix: </span><Words text={finding.fixReason} /></div>}
                </li>
              ))}
            </ul>
          )}
          {review.state === 'done' && shown.length === 0 && <p className="text-sm text-accent-cool">No problem survived checking.</p>}
          {ruledOut.length > 0 && (
            <details className="text-sm text-ink-400">
              <summary className="min-h-11 cursor-pointer py-2">{ruledOut.length} raised and ruled out</summary>
              <ul className="space-y-2">{ruledOut.map((finding, index) => <li key={`ruled-${index}`}><Words text={finding.title} /><div className="text-ink-300"><span>Checker: </span><Words text={finding.reason ?? ''} /></div></li>)}</ul>
            </details>
          )}
          {hidden.length > 0 && (
            <details className="text-sm text-ink-400">
              <summary className="min-h-11 cursor-pointer py-2">{hidden.length} hidden by dismissals</summary>
              <ul className="space-y-2">{hidden.map(({ finding, index }) => (
                <li key={`hidden-${index}`}>
                  <Words text={finding.title} /> <span className="font-mono">{finding.file}:{finding.line}</span>
                  <div>Dismissed: {finding.dismissed?.reason}</div>
                  <button type="button" onClick={() => void send({ restore: index })} className="min-h-11 text-accent underline underline-offset-4">Restore</button>
                </li>
              ))}</ul>
            </details>
          )}
          {review.state !== 'working' && (
            confirmDelete ? (
              <Button tone="stop" filled onClick={() => { setConfirmDelete(false); void send({ delete: true }); }}>Delete for good</Button>
            ) : (
              <button type="button" onClick={() => setConfirmDelete(true)} className="min-h-11 text-sm text-danger">Delete this review</button>
            )
          )}
          {review.audit && review.state === 'done' && review.audit.gone.length > 0 && (
            <div className="text-sm text-ink-400"><p className="text-ink-300">Gone since the last audit</p>{review.audit.gone.map((item) => <p key={item.key}>{item.severity} · {item.title} · <span className="font-mono">{item.file}</span></p>)}</div>
          )}
          {review.audit && review.audit.notLookedAt.length > 0 && (
            <div className="text-sm text-ink-400"><p className="text-ink-300">Not looked at</p>{review.audit.notLookedAt.map((item) => <p key={item}>{item}</p>)}</div>
          )}
          {review.state === 'done' && shown.length > 0 && (
            fixing ? (
              <p role="status" className="text-sm text-ink-400">Fixing the ticked findings. Its run is in Runs.</p>
            ) : (
              <Button tone="go" filled disabled={toFix === 0} busy={sending} onClick={() => void sendOnce({ fix: true })}>
                {toFix === 0 ? 'Tick a finding to fix' : `Fix ${toFix} finding${toFix === 1 ? '' : 's'}`}
              </Button>
            )
          )}
          {review.fix?.state === 'failed' && review.fix.error && <p className="text-sm text-danger">{review.fix.error}</p>}
        </div>
      )}
    </Dialog>
  );
}

/** Starts a review of a run's uncommitted changes and returns its id. */
/** Starts a security audit of a phone project, or of folders in it. */
export async function startPhoneAudit(body: { projectId: string; scope: string[] }): Promise<{ id: string } | { error: string }> {
  const answer = await fetch('/api/phone/audits', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const json = answer ? await answer.json().catch(() => null) as { id?: string; error?: string } | null : null;
  if (answer?.ok && json?.id) return { id: json.id };
  return { error: json?.error ?? 'The audit could not be started.' };
}

export async function startPhoneReview(body: { projectId?: string; runId?: string; source?: unknown; model?: string; focus?: 'security'; fix?: true }): Promise<{ id: string } | { error: string }> {
  const answer = await fetch('/api/phone/reviews', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const json = answer ? await answer.json().catch(() => null) as { id?: string; error?: string } | null : null;
  if (answer?.ok && json?.id) return { id: json.id };
  return { error: json?.error ?? 'The review could not be started.' };
}

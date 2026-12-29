'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { ExternalLink, ListChecks, Square, Trash2 } from 'lucide-react';
import { Button, Dialog, IconButton } from '@/components/ui';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import { webAddress } from '@/lib/security/webAddress';
import { deleteReview, dismissAuditFinding, restoreAuditFinding, resumeAudit, setReviewTicked, startReviewFix, stopReview, type AuditView, type BoardReview, type Finding, type ProjectChoice } from './runsApi';
import type { Act } from './RunList';
import { AuditForm, ReviewForm, useModelSettings } from './StartForms';
import { StateLabel } from './RunState';
import { LoadingRows, StatePanel, TabToolbar } from './StatePanel';
import { fileCount, when } from './runsView';

const FIX_LABEL = { fixed: 'Fixed', not_fixed: 'Not fixed', already_fine: 'Already fine' } as const;

/** A finding with its Fix tick (when it can still be fixed), what the fixing run said, and in an audit, its evidence and dismissal. */
function FindingItem({ finding, tick, dismiss }: { finding: Finding; tick?: { onToggle: (ticked: boolean) => void; disabled: boolean }; dismiss?: { disabled: boolean; onDismiss: (reason: string) => void } }) {
  const ticked = !finding.unticked;
  const [dismissing, setDismissing] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <li className="border-t border-ink-700 py-2">
      <div className="flex items-start gap-2">
        {tick && (
          <label className="ui-target inline-flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 text-[13px] text-ink-300">
            <input type="checkbox" checked={ticked} disabled={tick.disabled} onChange={(event) => tick.onToggle(event.target.checked)} className="h-4 w-4 accent-accent-cool" />
            Fix
          </label>
        )}
        <p className="min-w-0 flex-1 text-[13px] text-ink-200">
          <span className={finding.severity === 'high' ? 'font-semibold text-warn' : 'font-semibold'}>{finding.severity}</span> · <MarkdownRenderer markdown={finding.title} className="inline text-ink-200" contentClassName="text-[13px] leading-5" />
          {finding.ruling === 'unchecked' && <span className="text-ink-400"> (not checked)</span>}
          {finding.fixStatus && <span className={finding.fixStatus === 'not_fixed' ? 'font-semibold text-warn' : 'font-semibold text-accent-cool'}> · {FIX_LABEL[finding.fixStatus]}</span>}
          {finding.change && <span className="text-ink-400"> · {finding.change === 'new' ? 'New' : 'Still there'}</span>}
          {finding.dismissed && <span className="text-ink-400"> · Dismissed</span>}
        </p>
      </div>
      {finding.evidence && <pre className="mt-1 overflow-x-auto rounded-md bg-ink-900 p-2 font-mono text-[12px] text-ink-300">{finding.evidence}</pre>}
      <p className="font-mono text-[13px] text-ink-400">{finding.file}:{finding.line}</p>
      <MarkdownRenderer markdown={finding.problem} className="mt-1 text-ink-200" contentClassName="text-[13px] leading-5" />
      {finding.suggestion && <div className="mt-1 text-[13px] text-ink-400"><span>Suggested: </span><MarkdownRenderer markdown={finding.suggestion} className="inline text-ink-400" contentClassName="text-[13px] leading-5" /></div>}
      {finding.reason && <div className="mt-1 text-[13px] text-ink-400"><span>Checker: </span><MarkdownRenderer markdown={finding.reason} className="inline text-ink-400" contentClassName="text-[13px] leading-5" /></div>}
      {finding.fixReason && <div className="mt-1 text-[13px] text-ink-400"><span>Fix: </span><MarkdownRenderer markdown={finding.fixReason} className="inline text-ink-400" contentClassName="text-[13px] leading-5" /></div>}
      {finding.dismissed && <div className="mt-1 text-[13px] text-ink-400"><span>Dismissed: </span>{finding.dismissed.reason}</div>}
      {dismiss && !finding.dismissed && (
        <div className="mt-1">
          {dismissing ? (
            <form className="flex flex-wrap items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (reason.trim()) dismiss.onDismiss(reason.trim()); }}>
              <label className="sr-only" htmlFor={`dismiss-${finding.file}-${finding.line}`}>Why it is dismissed</label>
              <input id={`dismiss-${finding.file}-${finding.line}`} className="min-h-9 min-w-0 flex-1 rounded-md border border-ink-700 bg-ink-900 px-2 text-[13px] text-ink-100" placeholder="Why it is not a problem" value={reason} onChange={(event) => setReason(event.target.value)} />
              <Button tone="go" filled type="submit" disabled={dismiss.disabled || !reason.trim()}>Dismiss</Button>
            </form>
          ) : (
            <button type="button" disabled={dismiss.disabled} onClick={() => setDismissing(true)} className="ui-target inline-flex min-h-9 items-center rounded-md px-2 text-[13px] text-ink-400 hover:bg-ink-800 hover:text-ink-100">Dismiss</button>
          )}
        </div>
      )}
    </li>
  );
}

/** An audit's parts as they stand, and what it did not look at. */
function AuditParts({ audit, live }: { audit: AuditView; live: boolean }) {
  return (
    <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[13px] text-ink-400">
      {audit.parts.map((part) => (
        <li key={part.id}>
          {part.name}: {part.state === 'done' ? 'checked' : part.state === 'working' ? (live ? 'checking' : 'not finished') : part.state === 'failed' ? 'did not finish' : 'waiting'}
          {part.note && <span className="text-warn"> ({part.note})</span>}
        </li>
      ))}
    </ul>
  );
}

export function ReviewItem({ review, busy, act }: { review: BoardReview; busy: string | null; act: Act }) {
  const [ruledOut, setRuledOut] = useState(false);
  const settings = useModelSettings();
  // Each finding keeps its place in the review's list, which is how the server is told which one a tick means.
  // A finding a person dismissed is hidden, with a count, until it is shown again or restored.
  const shown = review.findings.map((finding, index) => ({ finding, index })).filter((item) => item.finding.ruling !== 'dismissed' && !item.finding.dismissed);
  const hidden = review.findings.map((finding, index) => ({ finding, index })).filter((item) => item.finding.dismissed);
  const [showHidden, setShowHidden] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dismissed = review.findings.filter((finding) => finding.ruling === 'dismissed');
  const fixing = review.fix?.state === 'working';
  const toFix = review.findings.filter((finding) => finding.ruling === 'real' && !finding.unticked && !finding.fixStatus).length;
  const canTick = review.state === 'done' && !fixing;
  const progress = `${review.stage}:${review.reviewers.answered}:${review.findings.length}`;
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (review.state !== 'working') return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [review.state, progress]);
  // A finished review counts as read only when the person opens it: going into its row, or arriving from its Needs you link
  // (/runs#reviews/<id>). Merely listing reviews does not take it off Needs you.
  const row = useRef<HTMLLIElement>(null);
  const open = () => {
    if (review.state === 'done') void fetch(`/api/code-space/reviews/${encodeURIComponent(review.id)}`).catch(() => undefined);
  };
  useEffect(() => {
    if (window.location.hash !== `#reviews/${encodeURIComponent(review.id)}`) return;
    row.current?.scrollIntoView?.({ block: 'start' });
    open();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- opens once, when the link arrives
  }, [review.id]);
  return (
    <li ref={row} onFocus={open} className="border-t border-ink-700 py-3">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
            <StateLabel state={review.state} />
            <p className="min-w-0 text-sm text-ink-100">
              {webAddress(review.url) ? (
                <a href={webAddress(review.url) ?? undefined} target="_blank" rel="noreferrer noopener" className="inline-flex items-center gap-1 underline underline-offset-4">
                  {review.title}
                  <ExternalLink size={12} aria-hidden />
                </a>
              ) : (
                review.title
              )}
            </p>
          </div>
          <p className="mt-0.5 text-[13px] text-ink-400 tabular-nums">
            {review.projectName} · {fileCount(review.files.length)} · {review.reviewers.answered} of {review.reviewers.asked} reviewers answered · started {when(review.createdAt)}
            {review.state === 'working' && ` · ${review.stage}`}
          </p>
          {review.state === 'working' && takingAWhile && <p role="status" className="mt-1 text-[13px] text-ink-400">The model is taking a while. You can stop it.</p>}
          {review.error && <p className="mt-1 text-[13px] text-danger">{review.error}</p>}
          {review.notReviewed.length > 0 && <p className="mt-1 text-[13px] text-warn">Too large to review: {review.notReviewed.join(', ')}</p>}
          {review.audit && <AuditParts audit={review.audit} live={review.state === 'working'} />}
          {review.audit && (review.state === 'stopped' || review.state === 'failed') && (
            <div className="mt-2">
              <Button tone="go" filled disabled={busy === review.id} onClick={() => act(review.id, () => resumeAudit(review.id, settings.target(settings.chosen)), 'The audit could not be carried on.')}>Carry on</Button>
            </div>
          )}
        </div>
        {review.state === 'working' && (
          <IconButton icon={Square} label="Stop review" tip="Stop this review" tone="stop" disabled={busy === review.id} onClick={() => act(review.id, () => stopReview(review.id), 'The review could not be stopped.')} />
        )}
        {review.state !== 'working' && (
          confirmDelete ? (
            <Button tone="stop" filled disabled={busy === review.id} onClick={() => { setConfirmDelete(false); act(review.id, () => deleteReview(review.id), 'The review could not be deleted.'); }}>Delete for good</Button>
          ) : (
            <IconButton icon={Trash2} label="Delete" tip="Delete this review" tone="stop" disabled={busy === review.id} onClick={() => setConfirmDelete(true)} />
          )
        )}
      </div>
      {shown.length > 0 && (
        <ul className="mt-2">
          {shown.map(({ finding, index }) => (
            <FindingItem
              key={`${finding.file}:${finding.line}:${index}`}
              finding={finding}
              tick={canTick && finding.ruling === 'real' && !finding.fixStatus ? { disabled: busy === review.id || Boolean(finding.dismissed), onToggle: (ticked) => act(review.id, () => setReviewTicked(review.id, index, ticked), 'The finding could not be ticked.') } : undefined}
              dismiss={review.audit && review.state === 'done' ? { disabled: busy === review.id, onDismiss: (reason) => act(review.id, () => dismissAuditFinding(review.id, index, reason), 'The finding could not be dismissed.') } : undefined}
            />
          ))}
        </ul>
      )}
      {review.audit && review.state === 'done' && review.audit.gone.length > 0 && (
        <div className="mt-2">
          <p className="text-[13px] text-ink-300">Gone since the last audit</p>
          <ul className="text-[13px] text-ink-400">{review.audit.gone.map((item) => <li key={item.key}>{item.severity} · {item.title} · <span className="font-mono">{item.file}</span></li>)}</ul>
        </div>
      )}
      {review.audit && review.audit.notLookedAt.length > 0 && (
        <div className="mt-2">
          <p className="text-[13px] text-ink-300">Not looked at</p>
          <ul className="text-[13px] text-ink-400">{review.audit.notLookedAt.map((item) => <li key={item}>{item}</li>)}</ul>
        </div>
      )}
      {review.state === 'done' && shown.length === 0 && <p className="mt-2 text-[13px] text-accent-cool">No problem survived checking.</p>}
      {shown.length > 0 && review.state === 'done' && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
          {fixing ? (
            <p role="status" className="text-[13px] text-ink-400">Fixing the ticked findings. Its run is in Runs.</p>
          ) : (
            <Button tone="go" filled disabled={toFix === 0 || busy === review.id} onClick={() => act(review.id, () => startReviewFix(review.id), 'The fix could not be started.')}>
              {toFix === 0 ? 'Tick a finding to fix' : `Fix ${toFix} finding${toFix === 1 ? '' : 's'}`}
            </Button>
          )}
          <p className="text-[13px] text-ink-400">Each one is checked against the code first. A finding can be refused, with the reason.</p>
        </div>
      )}
      {review.fix?.state === 'failed' && review.fix.error && <p className="mt-2 text-[13px] text-danger">{review.fix.error}</p>}
      {review.fix?.sessionId && (
        <p className="mt-2 text-[13px] text-ink-400">
          <Link href={`/code?session=${encodeURIComponent(review.fix.sessionId)}`} className="text-accent underline underline-offset-4">Open the run</Link>
        </p>
      )}
      {hidden.length > 0 && (
        <div className="mt-2">
          <button type="button" aria-expanded={showHidden} onClick={() => setShowHidden(!showHidden)} className="ui-target inline-flex min-h-9 items-center rounded-md px-2 text-[13px] text-ink-400 hover:bg-ink-800 hover:text-ink-100">
            {showHidden ? 'Hide' : 'Show'} {hidden.length} hidden by dismissals
          </button>
          {showHidden && (
            <ul className="mt-1">
              {hidden.map(({ finding, index }) => (
                <li key={`${finding.file}:${finding.line}:${index}`} className="border-t border-ink-700 py-2 text-[13px] text-ink-300">
                  <span className="font-mono text-ink-400">{finding.file}:{finding.line}</span> · {finding.title}
                  <div className="text-ink-400">Dismissed: {finding.dismissed?.reason}</div>
                  <button type="button" disabled={busy === review.id} onClick={() => act(review.id, () => restoreAuditFinding(review.id, index), 'The finding could not be restored.')} className="ui-target mt-1 inline-flex min-h-9 items-center rounded-md px-2 text-accent underline underline-offset-4">Restore</button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {dismissed.length > 0 && (
        <div className="mt-2">
          <button type="button" aria-expanded={ruledOut} onClick={() => setRuledOut(!ruledOut)} className="ui-target inline-flex min-h-9 items-center rounded-md px-2 text-[13px] text-ink-400 hover:bg-ink-800 hover:text-ink-100">
            {ruledOut ? 'Hide' : 'Show'} {dismissed.length} raised and ruled out
          </button>
          {ruledOut && <ul className="mt-1">{dismissed.map((finding, i) => <FindingItem key={i} finding={finding} />)}</ul>}
        </div>
      )}
    </li>
  );
}

/** The Reviews tab: a review of uncommitted changes, a branch or a pull request, with its findings once checked. */
export function ReviewsPanel({ reviews, loading, projects, busy, act, onStarted }: { reviews: BoardReview[] | null; loading: boolean; projects: ProjectChoice[]; busy: string | null; act: Act; onStarted: () => void }) {
  const [adding, setAdding] = useState<false | 'review' | 'audit'>(false);
  return (
    <section aria-label="Reviews" className="space-y-3">
      <TabToolbar
        text="A review reads a change and checks each problem it raises before you see it. Problems that do not hold up are listed as ruled out."
        action={
          <div className="flex flex-wrap gap-2">
            <Button tone="go" disabled={projects.length === 0} onClick={() => setAdding('audit')}>Security audit</Button>
            <Button tone="go" filled disabled={projects.length === 0} onClick={() => setAdding('review')}>Review a change</Button>
          </div>
        }
      />
      {projects.length === 0 && <p className="text-[13px] text-ink-400">Open a project in Code Space first, then you can review a change in it.</p>}
      {adding === 'review' && (
        <Dialog title="Review a change" width={600} onClose={() => setAdding(false)}>
          <ReviewForm projects={projects} onStarted={() => { setAdding(false); onStarted(); }} />
        </Dialog>
      )}
      {adding === 'audit' && (
        <Dialog title="Security audit" width={600} onClose={() => setAdding(false)}>
          <AuditForm projects={projects} onStarted={() => { setAdding(false); onStarted(); }} />
        </Dialog>
      )}
      {loading && !reviews ? (
        <LoadingRows label="Loading reviews" rows={2} />
      ) : !reviews?.length ? (
        <StatePanel Icon={ListChecks} title="No reviews yet">Start one with Review a change.</StatePanel>
      ) : (
        <ul>{reviews.map((review) => <ReviewItem key={review.id} review={review} busy={busy} act={act} />)}</ul>
      )}
    </section>
  );
}

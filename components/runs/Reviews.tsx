'use client';

import { useEffect, useState } from 'react';
import { ExternalLink, ListChecks, Square } from 'lucide-react';
import { Button, Dialog, IconButton } from '@/components/ui';
import { MarkdownRenderer } from '@/components/markdown/MarkdownRenderer';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import { webAddress } from '@/lib/security/webAddress';
import { stopReview, type BoardReview, type Finding, type ProjectChoice } from './runsApi';
import type { Act } from './RunList';
import { ReviewForm } from './StartForms';
import { StateLabel } from './RunState';
import { LoadingRows, StatePanel, TabToolbar } from './StatePanel';
import { fileCount, when } from './runsView';

function FindingItem({ finding }: { finding: Finding }) {
  return (
    <li className="border-t border-ink-700 py-2">
      <p className="text-[13px] text-ink-200">
        <span className={finding.severity === 'high' ? 'font-semibold text-warn' : 'font-semibold'}>{finding.severity}</span> · <MarkdownRenderer markdown={finding.title} className="inline text-ink-200" contentClassName="text-[13px] leading-5" />
        {finding.ruling === 'unchecked' && <span className="text-ink-400"> (not checked)</span>}
      </p>
      <p className="font-mono text-[13px] text-ink-400">{finding.file}:{finding.line}</p>
      <MarkdownRenderer markdown={finding.problem} className="mt-1 text-ink-200" contentClassName="text-[13px] leading-5" />
      {finding.suggestion && <div className="mt-1 text-[13px] text-ink-400"><span>Suggested: </span><MarkdownRenderer markdown={finding.suggestion} className="inline text-ink-400" contentClassName="text-[13px] leading-5" /></div>}
      {finding.reason && <div className="mt-1 text-[13px] text-ink-400"><span>Checker: </span><MarkdownRenderer markdown={finding.reason} className="inline text-ink-400" contentClassName="text-[13px] leading-5" /></div>}
    </li>
  );
}

export function ReviewItem({ review, busy, act }: { review: BoardReview; busy: string | null; act: Act }) {
  const [ruledOut, setRuledOut] = useState(false);
  const shown = review.findings.filter((finding) => finding.ruling !== 'dismissed');
  const dismissed = review.findings.filter((finding) => finding.ruling === 'dismissed');
  const progress = `${review.stage}:${review.reviewers.answered}:${review.findings.length}`;
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (review.state !== 'working') return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [review.state, progress]);
  return (
    <li className="border-t border-ink-700 py-3">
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
        </div>
        {review.state === 'working' && (
          <IconButton icon={Square} label="Stop review" tip="Stop this review" tone="stop" disabled={busy === review.id} onClick={() => act(review.id, () => stopReview(review.id), 'The review could not be stopped.')} />
        )}
      </div>
      {shown.length > 0 && <ul className="mt-2">{shown.map((finding, i) => <FindingItem key={`${finding.file}:${finding.line}:${i}`} finding={finding} />)}</ul>}
      {review.state === 'done' && shown.length === 0 && <p className="mt-2 text-[13px] text-accent-cool">No problem survived checking.</p>}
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
  const [adding, setAdding] = useState(false);
  return (
    <section aria-label="Reviews" className="space-y-3">
      <TabToolbar
        text="A review reads a change and checks each problem it raises before you see it. Problems that do not hold up are listed as ruled out."
        action={<Button tone="go" filled disabled={projects.length === 0} onClick={() => setAdding(true)}>Review a change</Button>}
      />
      {projects.length === 0 && <p className="text-[13px] text-ink-400">Open a project in Code Space first, then you can review a change in it.</p>}
      {adding && (
        <Dialog title="Review a change" width={600} onClose={() => setAdding(false)}>
          <ReviewForm projects={projects} onStarted={() => { setAdding(false); onStarted(); }} />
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

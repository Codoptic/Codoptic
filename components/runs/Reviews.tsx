'use client';

import { stopReview, type BoardReview, type Finding } from './runsApi';
import type { Act } from './RunList';
import { Button, State } from './ui';

function FindingItem({ finding }: { finding: Finding }) {
  return (
    <li className="border-t border-[var(--rl-rule)] py-2">
      <p className="text-[13px] text-[var(--rl-text)]">
        <strong className={finding.severity === 'high' ? 'text-[var(--rl-edit)]' : ''}>{finding.severity}</strong> · {finding.title}
        {finding.ruling === 'unchecked' && <span className="text-[var(--rl-muted)]"> (not checked)</span>}
      </p>
      <p className="font-mono text-[13px] text-[var(--rl-muted)]">{finding.file}:{finding.line}</p>
      <p className="mt-1 whitespace-pre-wrap text-[13px] text-[var(--rl-text)]">{finding.problem}</p>
      {finding.suggestion && <p className="mt-1 whitespace-pre-wrap text-[13px] text-[var(--rl-muted)]">Suggested: {finding.suggestion}</p>}
      {finding.reason && <p className="mt-1 whitespace-pre-wrap text-[13px] text-[var(--rl-muted)]">Checker: {finding.reason}</p>}
    </li>
  );
}

export function ReviewItem({ review, busy, act }: { review: BoardReview; busy: string | null; act: Act }) {
  const shown = review.findings.filter((finding) => finding.ruling !== 'dismissed');
  const dismissed = review.findings.filter((finding) => finding.ruling === 'dismissed');
  return (
    <li className="border-t border-[var(--rl-rule)] py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-80">
          <p className="text-[14px] text-[var(--rl-text)]">
            {review.url ? (
              <a href={review.url} target="_blank" rel="noreferrer noopener" className="underline underline-offset-4">{review.title}</a>
            ) : (
              review.title
            )}
          </p>
          <p className="text-[13px] text-[var(--rl-muted)]">
            {review.projectName} · {review.files.length} files · {review.reviewers.answered} of {review.reviewers.asked} reviewers answered
            {review.state === 'working' && ` · ${review.stage}`}
          </p>
          {review.error && <p className="mt-1 text-[13px] text-[var(--rl-edit)]">{review.error}</p>}
          {review.notReviewed.length > 0 && <p className="mt-1 text-[13px] text-[var(--rl-edit)]">Too large to review: {review.notReviewed.join(', ')}</p>}
        </div>
        <div className="flex items-center gap-3">
          <State state={review.state} />
          {review.state === 'working' && (
            <Button disabled={busy === review.id} onClick={() => act(review.id, () => stopReview(review.id), 'The review could not be stopped.')}>
              Stop
            </Button>
          )}
        </div>
      </div>
      {shown.length > 0 && <ul className="mt-2">{shown.map((finding, i) => <FindingItem key={`${finding.file}:${finding.line}:${i}`} finding={finding} />)}</ul>}
      {review.state === 'done' && shown.length === 0 && <p className="mt-2 text-[13px] text-[var(--rl-test)]">No problem survived checking.</p>}
      {dismissed.length > 0 && (
        <details className="mt-2">
          <summary className="cursor-pointer text-[13px] text-[var(--rl-muted)]">{dismissed.length} raised and ruled out</summary>
          <ul className="mt-2">{dismissed.map((finding, i) => <FindingItem key={i} finding={finding} />)}</ul>
        </details>
      )}
    </li>
  );
}

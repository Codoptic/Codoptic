'use client';

import { Square } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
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
}

const FIX_LABEL = { fixed: 'Fixed', not_fixed: 'Not fixed', already_fine: 'Already fine' } as const;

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
}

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
  const shown = review?.findings.map((finding, index) => ({ finding, index })).filter((item) => item.finding.ruling !== 'dismissed') ?? [];
  const fixing = review?.fix?.state === 'working';
  const toFix = review?.findings.filter((finding) => finding.ruling === 'real' && !finding.unticked && !finding.fixStatus).length ?? 0;
  const send = async (body: Record<string, unknown>) => {
    const answer = await fetch(`/api/phone/reviews/${encodeURIComponent(id)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    if (!answer?.ok) setProblem((await answer?.json().catch(() => null) as { error?: string } | null)?.error ?? 'That did not go through.');
    else setProblem(null);
    await load();
  };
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
                    <div className="min-w-0 flex-1"><span className={finding.severity === 'high' ? 'font-semibold text-warn' : 'font-semibold'}>{finding.severity}</span> · <Words text={finding.title} />{finding.ruling === 'unchecked' && <span className="text-ink-400"> (not checked)</span>}{finding.fixStatus && <span className={finding.fixStatus === 'not_fixed' ? 'font-semibold text-warn' : 'font-semibold text-accent-cool'}> · {FIX_LABEL[finding.fixStatus]}</span>}</div>
                  </div>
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
          {review.state === 'done' && shown.length > 0 && (
            fixing ? (
              <p role="status" className="text-sm text-ink-400">Fixing the ticked findings. Its run is in Runs.</p>
            ) : (
              <Button tone="go" filled disabled={toFix === 0} onClick={() => void send({ fix: true })}>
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
export async function startPhoneReview(body: { projectId?: string; runId?: string; source?: unknown; model?: string; focus?: 'security'; fix?: true }): Promise<{ id: string } | { error: string }> {
  const answer = await fetch('/api/phone/reviews', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const json = answer ? await answer.json().catch(() => null) as { id?: string; error?: string } | null : null;
  if (answer?.ok && json?.id) return { id: json.id };
  return { error: json?.error ?? 'The review could not be started.' };
}

'use client';

import { useCallback, useEffect, useState } from 'react';
import { ChevronLeft, Copy, MessageSquarePlus, Share2 } from 'lucide-react';
import { Button, Dialog, field, IconButton } from '@/components/ui';
import { SLOW_REPLY_MS } from '@/components/code-space/workspace/runStatus';
import type { ReportItem, ReportOpen } from '@/lib/remote/reports';
import type { ActResult } from '@/lib/remote/types';
import { exportMarkdown, researchedOn } from '@/lib/research/text';
import type { ReportStage } from '@/lib/research/types';
import { requestId } from './connection';
import { ago, useNow, Words } from './parts';

const STAGE: Record<ReportStage, string> = {
  planning: 'Making a plan',
  plan_ready: 'The plan waits for you',
  researching: 'Reading sources',
  gaps: 'Checking for gaps',
  writing: 'Writing the report',
  checking: 'Checking each claim',
  done: 'Done',
};

/** The research reports on this Mac, read only: the list, and one report in full. Nothing here starts or changes a report. */
export function ReportsSheet({ onClose }: { onClose: () => void }) {
  const now = useNow();
  const [list, setList] = useState<ReportItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const loadList = useCallback(() => {
    fetch('/api/phone/research').then((response) => (response.ok ? response.json() : Promise.reject(new Error('list')))).then((value: { reports: ReportItem[] }) => { setList(value.reports); setFailed(false); }).catch(() => setFailed(true));
  }, []);
  useEffect(() => { loadList(); }, [loadList]);
  const anyRunning = list?.some((report) => report.status === 'running') ?? false;
  useEffect(() => {
    if (!anyRunning) return;
    const timer = setInterval(() => { if (!document.hidden) loadList(); }, 2_000);
    return () => clearInterval(timer);
  }, [anyRunning, loadList]);
  if (open) return <ReportReader key={open} id={open} onBack={() => setOpen(null)} onClose={onClose} onOpen={setOpen} />;
  return (
    <Dialog title="Research reports" description="Read only. Start or change research in Codoptic on your Mac." onClose={onClose}>
      {failed && <p role="alert" className="text-sm text-danger">The reports could not be read. Check the line and try again.</p>}
      {list && !list.length && <p className="text-base text-ink-300">No research reports on this Mac yet.</p>}
      <ul className="-mx-3 -my-1">
        {list?.map((report) => (
          <li key={report.id}>
            <button type="button" onClick={() => setOpen(report.id)} className="flex min-h-14 w-full flex-col items-start gap-0.5 rounded-xl px-3 py-2 text-left active:bg-ink-800">
              <div className="w-full truncate text-base text-ink-100"><Words text={report.title} asTyped /></div>
              <span className="text-[13px] leading-5 text-ink-400">{report.status === 'running' ? `${STAGE[report.stage]} · ` : ''}{report.sourceCount} sources · {ago(report.updatedAt, now)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function ReportReader({ id, onBack, onClose, onOpen }: { id: string; onBack: () => void; onClose: () => void; onOpen: (id: string) => void }) {
  const [report, setReport] = useState<ReportOpen | null>(null);
  const [state, setState] = useState<'loading' | 'missing' | 'ready'>('loading');
  const [carrying, setCarrying] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const load = useCallback(() => {
    fetch(`/api/phone/research/${encodeURIComponent(id)}`).then((response) => (response.ok ? response.json() : null)).then((value: { report: ReportOpen } | null) => {
      if (value) { setReport(value.report); setState('ready'); } else setState('missing');
    }).catch(() => setState('missing'));
  }, [id]);
  useEffect(() => load(), [load]);
  useEffect(() => {
    if (report?.status !== 'running') return;
    const timer = setInterval(() => { if (!document.hidden) load(); }, 2_000);
    return () => clearInterval(timer);
  }, [load, report?.status]);
  const working = report?.status === 'running' && report.stage !== 'plan_ready';
  const progress = report ? `${report.stage}:${report.sourceCount}:${report.claimCount}:${report.markdown.length}` : '';
  const [takingAWhile, setTakingAWhile] = useState(false);
  useEffect(() => {
    setTakingAWhile(false);
    if (!working) return;
    const timer = setTimeout(() => setTakingAWhile(true), SLOW_REPLY_MS);
    return () => clearTimeout(timer);
  }, [working, progress]);
  /** Carries on a stopped report on the Mac. Finished questions are not researched again. */
  async function carryOn() {
    setCarrying(true);
    setFailure(null);
    try {
      const response = await fetch(`/api/phone/research/${encodeURIComponent(id)}/resume`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        setFailure(body?.error?.message ?? 'That did not work. Try again.');
        return;
      }
      load();
    } catch {
      setFailure('The report could not be carried on. Check the line and try again.');
    } finally {
      setCarrying(false);
    }
  }
  const canCarryOn = report?.status === 'partial' || report?.status === 'failed';
  const [asking, setAsking] = useState(false);
  const [question, setQuestion] = useState('');
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  /** Asks a follow-up on the Mac. A report that is not running can be followed up; the new one opens when it is made. */
  async function askFollowUp() {
    setSending(true);
    setFailure(null);
    try {
      const answer = await fetch(`/api/phone/research/${encodeURIComponent(id)}/followup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ requestId: requestId(), question }) });
      const result = (await answer.json().catch(() => null)) as (ActResult & { id?: string }) | null;
      if (!answer.ok || !result?.ok) return setFailure(result?.said ?? 'That did not work. Try again.');
      setQuestion('');
      setAsking(false);
      if (result.id) onOpen(result.id);
      else setNote(result.said);
    } catch {
      setFailure('No answer from your Mac. Check the connection and try again.');
    } finally {
      setSending(false);
    }
  }
  /** Copies the report as Markdown with its day under the title. */
  async function copy() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(exportMarkdown(report));
      setNote('Copied.');
    } catch {
      setNote('The report could not be copied here.');
    }
  }
  /** Shares the report through the phone’s share sheet, or copies it where there is none. */
  async function share() {
    if (!report) return;
    if (typeof navigator.share !== 'function') return copy();
    try {
      await navigator.share({ title: report.title, text: exportMarkdown(report) });
    } catch (error) {
      if (!(error instanceof DOMException && error.name === 'AbortError')) setNote('The report could not be shared here. Copy it instead.');
    }
  }
  const canAsk = report !== null && report.status !== 'running';
  return (
    <Dialog
      title={report?.title ?? 'Research report'}
      description={report ? [report.stopped ? `Stopped early. ${report.error ?? ''}`.trim() : `${report.sourceCount} sources`, `Researched ${researchedOn(report.createdAt)}`].join(' · ') : undefined}
      onClose={onClose}
      actions={
        <div className="flex flex-col gap-2">
          {canCarryOn && <Button tone="go" filled className="min-h-11 w-full" busy={carrying} onClick={() => void carryOn()}>Carry on</Button>}
          <div className="flex justify-center"><IconButton icon={ChevronLeft} label="Back to reports" tip="Back to reports" className="!h-11 !w-11" onClick={onBack} /></div>
        </div>
      }
    >
      {report && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <IconButton icon={Share2} label="Share the report" tip="Share" disabled={!report.markdown} onClick={() => void share()} />
          <IconButton icon={Copy} label="Copy the report" tip="Copy" disabled={!report.markdown} onClick={() => void copy()} />
          {canAsk && <IconButton icon={MessageSquarePlus} label="Ask a follow-up" tip="Ask a follow-up" tone="go" pressed={asking} onClick={() => setAsking((now) => !now)} />}
        </div>
      )}
      {note && <p role="status" className="mb-3 text-[13px] text-ink-300">{note}</p>}
      {asking && (
        <form className="mb-4 flex flex-col gap-2" onSubmit={(event) => { event.preventDefault(); if (question.trim() && !sending) void askFollowUp(); }}>
          <label className="flex flex-col gap-1 text-[13px] text-ink-300">Your follow-up question
            <textarea value={question} onChange={(event) => setQuestion(event.target.value)} maxLength={2000} rows={3} className={`${field} text-base`} />
          </label>
          <Button type="submit" tone="go" filled className="min-h-11 self-end" busy={sending} disabled={!question.trim() || sending} aria-label="Send the follow-up">Send</Button>
        </form>
      )}
      {state === 'loading' && <p className="text-base text-ink-300">Reading the report…</p>}
      {state === 'missing' && <p role="alert" className="text-sm text-danger">That report is no longer on this Mac.</p>}
      {failure && <p role="alert" className="text-sm text-danger">{failure}</p>}
      {report?.status === 'running' && <p role="status" className="mb-3 text-sm text-ink-400">{STAGE[report.stage]}</p>}
      {working && takingAWhile && <p role="status" className="mb-3 text-sm text-ink-400">The model is taking a while. You can stop it on your Mac.</p>}
      {report && <Words text={report.markdown} />}
    </Dialog>
  );
}

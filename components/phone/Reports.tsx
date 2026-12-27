'use client';

import { useCallback, useEffect, useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import type { ReportItem, ReportOpen } from '@/lib/remote/reports';
import { researchedOn } from '@/lib/research/text';
import { ago, useNow, Words } from './parts';

/** The research reports on this Mac, read only: the list, and one report in full. Nothing here starts or changes a report. */
export function ReportsSheet({ onClose }: { onClose: () => void }) {
  const now = useNow();
  const [list, setList] = useState<ReportItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    fetch('/api/phone/research').then((response) => (response.ok ? response.json() : Promise.reject(new Error('list')))).then((value: { reports: ReportItem[] }) => setList(value.reports)).catch(() => setFailed(true));
  }, []);
  if (open) return <ReportReader id={open} onBack={() => setOpen(null)} onClose={onClose} />;
  return (
    <Dialog title="Research reports" description="Read only. Start or change research in Codoptic on your Mac." onClose={onClose}>
      {failed && <p role="alert" className="text-sm text-danger">The reports could not be read. Check the line and try again.</p>}
      {list && !list.length && <p className="text-base text-ink-300">No research reports on this Mac yet.</p>}
      <ul className="-mx-3 -my-1">
        {list?.map((report) => (
          <li key={report.id}>
            <button type="button" onClick={() => setOpen(report.id)} className="flex min-h-14 w-full flex-col items-start gap-0.5 rounded-xl px-3 py-2 text-left active:bg-ink-800">
              <span className="w-full truncate text-base text-ink-100">{report.title}</span>
              <span className="text-[13px] leading-5 text-ink-400">{report.sourceCount} sources · {ago(report.updatedAt, now)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function ReportReader({ id, onBack, onClose }: { id: string; onBack: () => void; onClose: () => void }) {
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
  return (
    <Dialog
      title={report?.title ?? 'Research report'}
      description={report ? [report.stopped ? `Stopped early. ${report.error ?? ''}`.trim() : `${report.sourceCount} sources`, `Researched ${researchedOn(report.createdAt)}`].join(' · ') : undefined}
      onClose={onClose}
      actions={
        <div className="flex flex-col gap-2">
          {canCarryOn && <Button tone="go" filled className="min-h-11 w-full" busy={carrying} onClick={() => void carryOn()}>Carry on</Button>}
          <Button className="min-h-11 w-full" onClick={onBack}>Back to reports</Button>
        </div>
      }
    >
      {state === 'loading' && <p className="text-base text-ink-300">Reading the report…</p>}
      {state === 'missing' && <p role="alert" className="text-sm text-danger">That report is no longer on this Mac.</p>}
      {failure && <p role="alert" className="text-sm text-danger">{failure}</p>}
      {report && <Words text={report.markdown} />}
    </Dialog>
  );
}

'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowUp } from 'lucide-react';
import { useModelSettings } from '@/components/runs/StartForms';
import { LoadingRows } from '@/components/runs/StatePanel';
import { Button, field } from '@/components/ui';
import type { ResearchSummary } from '@/lib/research/types';
import { ResearchList } from './ResearchList';

/** Ask a research question, and every report so far. A report whose plan waits for the person counts as needing them. */
export function ResearchPanel({ onAttention }: { onAttention?: (count: number) => void }) {
  const router = useRouter();
  const settings = useModelSettings();
  const [reports, setReports] = useState<ResearchSummary[] | null>(null);
  const [question, setQuestion] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const attention = useRef(onAttention);
  useLayoutEffect(() => {
    attention.current = onAttention;
  });

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/research', { cache: 'no-store' });
      if (!res.ok) throw new Error('unavailable');
      const next = ((await res.json()) as { reports: ResearchSummary[] }).reports;
      setReports(next);
      setError(null);
      attention.current?.(next.filter((report) => report.status === 'running' && report.stage === 'plan_ready').length);
    } catch {
      setError('The reports could not be read. Check that Codoptic is running.');
    }
  }, []);

  const working = reports?.some((report) => report.status === 'running') ?? false;
  useEffect(() => {
    void load();
    const timer = setInterval(() => {
      if (!document.hidden) void load();
    }, working ? 4_000 : 20_000);
    return () => clearInterval(timer);
  }, [load, working]);

  async function start(event: FormEvent) {
    event.preventDefault();
    if (question.trim().length < 3 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/research', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ question: question.trim(), ...settings.target(settings.chosen) }) });
      const json = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (res.ok && json.id) return router.push(`/research/${json.id}`);
      setError(json.error ?? 'The research did not start.');
    } catch {
      setError('Could not reach Codoptic. Check that it is running.');
    }
    setBusy(false);
  }

  return (
    <div className="space-y-6">
      <form onSubmit={(event) => void start(event)} className="space-y-2">
        <label htmlFor="research-question" className="text-[13px] font-medium text-ink-300">What should be researched?</label>
        <textarea
          id="research-question"
          rows={3}
          maxLength={2000}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          placeholder="Which open-source job queue suits a small Node app, and what are the trade-offs?"
          className={`${field} min-h-24 resize-y py-2`}
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] text-ink-400">You see the plan first and can change it.</p>
          <Button type="submit" tone="go" filled icon={ArrowUp} busy={busy} disabled={question.trim().length < 3} className="min-h-11">Make a plan</Button>
        </div>
      </form>
      {error && <p role="alert" className="text-[13px] text-danger">{error}</p>}
      {reports ? <ResearchList reports={reports} /> : !error ? <LoadingRows label="Reading the reports" /> : null}
    </div>
  );
}

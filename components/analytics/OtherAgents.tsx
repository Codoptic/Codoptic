'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Bot, RefreshCw } from 'lucide-react';
import type { ImportAgentTotals, ImportReport, ImportSourceStatus } from '@/lib/analytics/types';
import { ErrorLine, IconButton, Switch } from '@/components/ui';
import { Amount } from './Amount';
import { estimateWords, importTotals, measureWords } from './figures';

/** What the sources route returns: the state of each agent, and the report for the range. Counts only. */
export interface SourcesView {
  sources: ImportSourceStatus[];
  busy: boolean;
  home: string;
  report: ImportReport;
}

/**
 * Other agents' usage, read from their own logs on this Mac. Each agent has its own switch; turning one on reads its logs, and turning
 * it off removes its figures. `writable` is false on the phone, which shows the same figures read only.
 */
export function OtherAgents({ endpoint, days, writable }: { endpoint: string; days: number; writable: boolean }) {
  const [view, setView] = useState<SourcesView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [tick, setTick] = useState(0);

  const scanning = view ? view.busy || view.sources.some((s) => s.scan.status !== 'idle') : false;

  useEffect(() => {
    const controller = new AbortController();
    fetch(`${endpoint}?days=${days}`, { signal: controller.signal, cache: 'no-store' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Other agents could not be read (${res.status}).`);
        return (await res.json()) as SourcesView;
      })
      .then((data) => {
        setView(data);
        setError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Other agents could not be read.');
      });
    return () => controller.abort();
  }, [endpoint, days, attempt, tick]);

  // While a scan runs, the figures are read again every two seconds so the progress is current. Nothing polls once it is done.
  useEffect(() => {
    if (!scanning) return;
    const id = window.setTimeout(() => setTick((n) => n + 1), 2000);
    return () => window.clearTimeout(id);
  }, [scanning, view]);

  const act = useCallback(async (body: Record<string, unknown>, key: string) => {
    setPending(key);
    try {
      const res = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store' });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) throw new Error(json.error?.message ?? 'That change did not work. Try again.');
      setError(null);
      setTick((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'That change did not work. Try again.');
    } finally {
      setPending(null);
    }
  }, [endpoint]);

  return (
    <section aria-labelledby="agents-title" className="flex flex-col gap-3 rounded-lg border border-ink-700 bg-ink-900 p-4">
      <div className="flex items-start gap-2">
        <Bot size={18} strokeWidth={1.9} aria-hidden className="mt-0.5 shrink-0 text-accent" />
        <div className="flex min-w-0 flex-col gap-1">
          <h2 id="agents-title" className="text-base font-semibold text-ink-100">
            Other agents on this Mac
          </h2>
          <p className="text-[13px] leading-5 text-ink-300">
            Read from each agent&apos;s own log, on this Mac. Only counts are kept: no messages, prompts or code.
          </p>
        </div>
      </div>

      {error ? <ErrorLine message={error} onRetry={() => setAttempt((n) => n + 1)} /> : null}
      {!view && !error ? <p className="text-sm text-ink-300">Reading other agents…</p> : null}

      {view ? <Totals view={view} /> : null}

      {view ? (
        <ul className="flex flex-col divide-y divide-ink-800">
          {view.sources.map((source) => {
            const figures = view.report.agents.find((a) => a.agent === source.id);
            return (
              <li key={source.id} className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
                <AgentRow source={source} figures={figures} writable={writable} busy={view.busy || pending !== null} onAct={act} pending={pending} />
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

function Totals({ view }: { view: SourcesView }) {
  const imported = importTotals(view.report.agents);
  const ledger = view.report.ledger.tokens;
  const all = imported.total + ledger;
  const ledgerEstimated = view.report.ledger.estimatedTokens ?? 0;
  const importedEstimate = estimateWords(imported.total, imported.estimated);
  const ownEstimate = estimateWords(ledger, ledgerEstimated);
  const allEstimate = estimateWords(all, (imported.estimated ?? 0) + ledgerEstimated);
  return (
    <div className="flex flex-col gap-3 rounded-md bg-ink-850 p-3">
      <h3 className="text-sm font-semibold text-ink-100">Across the other agents, in {view.report.range.days} days</h3>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-[13px] text-ink-300">All tokens</dt>
          <dd className="text-lg"><Amount value={imported.total} unit="tokens" /></dd>
          <dd className="text-[13px] text-ink-400">{importedEstimate ? `${importedEstimate === 'estimated' ? 'Estimated' : 'Partly estimated'} from text` : 'Everything these agents recorded'}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[13px] text-ink-300">Cache reads</dt>
          <dd className="text-lg"><Amount value={imported.cacheRead} /></dd>
          <dd className="text-[13px] text-ink-400">Part of all tokens</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-[13px] text-ink-300">Sessions</dt>
          <dd className="text-lg"><Amount value={imported.sessions} /></dd>
          <dd className="text-[13px] text-ink-400">Across the agents that report them</dd>
        </div>
      </dl>
      <div className="flex flex-col gap-1 border-t border-ink-700 pt-3 text-sm text-ink-200">
        <p>
          Codoptic&apos;s own runs: <Amount value={ledger} unit="tokens" />
          {ownEstimate ? ` (${ownEstimate})` : ''}, cache reads included (not split out here).
        </p>
        <p>
          All agents together, as recorded: <Amount value={all} unit="tokens" />
          {allEstimate ? ` (${allEstimate})` : ''}.
        </p>
        <p className="text-[13px] leading-5 text-ink-400">{view.report.combined.overlapNote}</p>
      </div>
    </div>
  );
}

function AgentRow({ source, figures, writable, busy, onAct, pending }: { source: ImportSourceStatus; figures: ImportAgentTotals | undefined; writable: boolean; busy: boolean; onAct: (body: Record<string, unknown>, key: string) => void; pending: string | null }) {
  const ready = source.availability === 'ready';
  const hint = !ready ? source.reason ?? measureWords(source.measure, source.availability) : source.enabled ? `${measureWords(source.measure)}. Turning off removes its figures here.` : measureWords(source.measure, source.availability);
  const scan = source.scan;
  const reading = scan.status !== 'idle';
  return (
    <>
      <div className="flex flex-col gap-1">
        {writable && ready ? (
          <Switch label={source.name} hint={hint} checked={source.enabled} disabled={busy} onChange={(next) => onAct({ action: next ? 'enable' : 'disable', source: source.id }, source.id)} />
        ) : (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-medium text-ink-100">{source.name}</p>
              <p className="text-[13px] leading-5 text-ink-400">{hint}</p>
            </div>
            <span className="shrink-0 text-sm text-ink-200">{source.enabled ? 'On' : 'Off'}</span>
          </div>
        )}
        <p className="break-all text-[13px] text-ink-400">Folder {source.folder}</p>
      </div>

      {source.enabled && figures ? (
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
          {figures.measure === 'tokens' ? (
            <>
              <Figure label="All tokens"><Amount value={figures.tokens} /></Figure>
              <Figure label="Cache reads"><Amount value={figures.cacheRead} /></Figure>
            </>
          ) : figures.measure === 'estimate' ? (
            <>
              <Figure label="Tokens, estimated"><Amount value={figures.tokens} /></Figure>
              <p className="col-span-2 text-[13px] leading-5 text-ink-400 sm:col-span-4">Counted from the text, each message once. Real use is higher, because every reply reads the conversation again.</p>
            </>
          ) : (
            <p className="col-span-2 text-sm text-ink-300 sm:col-span-4">This agent keeps sessions and days only, so no token count is shown.</p>
          )}
          <Figure label="Sessions"><Amount value={figures.sessions} /></Figure>
          <Figure label="Active days"><span className="font-semibold tabular-nums text-ink-100">{figures.activeDays}</span></Figure>
        </dl>
      ) : null}

      {source.enabled && !figures ? <p className="text-sm text-ink-300">No use in this range yet.</p> : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-[13px] text-ink-400">
          {reading ? (
            <div className="flex flex-col gap-1">
              <progress className="h-2 w-48 max-w-full overflow-hidden rounded-full" max={Math.max(1, scan.filesTotal)} value={scan.filesDone} aria-label={`Reading ${source.name}`} />
              <span>{scan.status === 'queued' ? 'Waiting to read' : `Reading ${scan.filesDone} of ${scan.filesTotal} files`}</span>
            </div>
          ) : scan.lastScanAt ? (
            <span>Last read {new Intl.DateTimeFormat('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(scan.lastScanAt))}</span>
          ) : (
            <span>{source.enabled ? 'Not read yet' : ''}</span>
          )}
          {scan.lastError ? <span className="block text-danger">{scan.lastError}</span> : null}
        </div>
        {writable && source.enabled ? (
          <IconButton icon={RefreshCw} label={`Read ${source.name} again`} tip="Read again" busy={pending === `${source.id}-rescan`} disabled={busy} onClick={() => onAct({ action: 'rescan', source: source.id }, `${source.id}-rescan`)} />
        ) : null}
      </div>
    </>
  );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[13px] text-ink-300">{label}</dt>
      <dd className="text-base">{children}</dd>
    </div>
  );
}

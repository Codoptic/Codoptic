'use client';

import { AlertTriangle, CircleCheck, CircleX, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui';
import type { HealthReport, HealthResult, HealthStatus } from '@/lib/health/types';

/** Shows the health checks and runs them on request. Nothing runs on page load, because the provider checks send real requests. */
export function HealthPanel() {
  const [report, setReport] = useState<HealthReport | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set when a new run failed, so the rows below are not mistaken for the current state.
  const [stale, setStale] = useState(false);

  async function run() {
    setRunning(true);
    setError(null);
    try {
      const response = await fetch('/api/health', { method: 'POST' });
      const body = (await response.json().catch(() => null)) as HealthReport | { error?: string } | null;
      if (!response.ok || !body || !('results' in body)) {
        setError((body && 'error' in body && body.error) || 'The checks did not run. Restart Codoptic and try again.');
        setStale(true);
        return;
      }
      setReport(body);
      setStale(false);
    } catch {
      setError('Codoptic could not be reached. Check that it is running.');
      setStale(true);
    } finally {
      setRunning(false);
    }
  }

  return (
    <section aria-label="Health checks" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p role="status" aria-live="polite" className="text-sm text-ink-400">
            {running ? 'Checking. Model providers are sent one short request each.' : summary(report)}
          </p>
        </div>
        <Button icon={RefreshCw} tone="go" filled busy={running} onClick={() => void run()}>
          Run checks
        </Button>
      </div>

      {error ? (
        <p role="alert" className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-ink-100">
          {error}
        </p>
      ) : null}

      {report && stale ? <p className="text-sm text-warn">These results are from an earlier run. The last run did not finish.</p> : null}

      {report ? (
        <ul className="flex flex-col divide-y divide-ink-700 rounded-lg border border-ink-700">
          {report.results.map((result) => (
            <HealthRow key={result.id} result={result} />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

export function summary(report: HealthReport | null): string {
  if (!report) return 'Not run yet. Run the checks to see whether Codoptic can store runs, reach its models and send alerts.';
  const failed = report.results.filter((result) => result.status === 'failed').length;
  const warned = report.results.filter((result) => result.status === 'warning').length;
  if (failed > 0) return `${failed} ${failed === 1 ? 'check' : 'checks'} failed${warned > 0 ? `, and ${warned} with warnings` : ''}. Each one says what to do.`;
  if (warned > 0) return `Passed, with ${warned} ${warned === 1 ? 'warning' : 'warnings'}. Each one says what to do.`;
  return 'Every check passed.';
}

export const ICON: Record<HealthStatus, { Icon: typeof CircleCheck; tone: string; word: string }> = {
  ok: { Icon: CircleCheck, tone: 'text-accent-cool', word: 'Passed' },
  warning: { Icon: AlertTriangle, tone: 'text-warn', word: 'Warning' },
  failed: { Icon: CircleX, tone: 'text-danger', word: 'Failed' },
};

function HealthRow({ result }: { result: HealthResult }) {
  const { Icon, tone, word } = ICON[result.status];
  return (
    <li className="flex gap-3 px-3 py-3">
      <Icon size={18} strokeWidth={1.9} className={`mt-0.5 shrink-0 ${tone}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink-100">
          {result.name} <span className={`ml-1 text-[13px] font-normal ${tone}`}>{word}</span>
        </p>
        <p className="text-sm text-ink-300 [overflow-wrap:anywhere]">{result.found}</p>
        {result.fix ? <p className="mt-1 text-sm text-ink-100 [overflow-wrap:anywhere]">Fix: {result.fix}</p> : null}
      </div>
    </li>
  );
}

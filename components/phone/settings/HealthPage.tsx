'use client';

import { RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui';
import { ICON, summary } from '@/components/health/HealthPanel';
import type { HealthReport, HealthResult } from '@/lib/health/types';
import { Said } from './settingsApi';
import type { PageProps } from './SettingsScreen';

/** The Mac's health checks, read on the phone. Nothing runs until Run checks is pressed, because the provider checks send real requests. */
export function HealthPage({ live }: PageProps) {
  const [report, setReport] = useState<HealthReport | null>(null);
  const [running, setRunning] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  async function run() {
    setRunning(true);
    setSaid(null);
    try {
      const answer = await fetch('/api/phone/health', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      if (answer.status === 401) return location.reload();
      const body = (await answer.json().catch(() => null)) as HealthReport | { error?: { message?: string } } | null;
      if (!answer.ok || !body || !('results' in body)) {
        const message = body && 'error' in body ? body.error?.message : undefined;
        setSaid(message ?? 'The checks did not run. Try again.');
        return;
      }
      setReport(body);
    } catch {
      setSaid('No answer from your Mac. Check the connection and try again.');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p role="status" aria-live="polite" className="min-w-0 flex-1 text-[13px] leading-5 text-ink-400">
          {running ? 'Checking. Model providers are sent one short request each.' : summary(report)}
        </p>
        <Button icon={RefreshCw} tone="go" filled className="min-h-11" busy={running} disabled={!live || running} onClick={() => void run()}>Run checks</Button>
      </div>
      <Said text={said} />
      {report && (
        <ul className="divide-y divide-ink-700 rounded-2xl border border-ink-700">
          {report.results.map((result) => <HealthRow key={result.id} result={result} />)}
        </ul>
      )}
    </div>
  );
}

function HealthRow({ result }: { result: HealthResult }) {
  const { Icon, tone, word } = ICON[result.status];
  return (
    <li className="flex gap-3 px-4 py-3">
      <Icon size={18} strokeWidth={1.9} className={`mt-0.5 shrink-0 ${tone}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[15px] font-medium text-ink-100">{result.name} <span className={`ml-1 text-[13px] font-normal ${tone}`}>{word}</span></p>
        <p className="text-[15px] leading-5 text-ink-300 [overflow-wrap:anywhere]">{result.found}</p>
        {result.fix && <p className="mt-1 text-[15px] leading-5 text-ink-100 [overflow-wrap:anywhere]">Fix: {result.fix}</p>}
      </div>
    </li>
  );
}

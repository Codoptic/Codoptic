import Link from 'next/link';
import { AlertTriangle, CheckCircle2, ListChecks, Loader2, XCircle, type LucideIcon } from 'lucide-react';
import type { ReportStatus, ResearchSummary } from '@/lib/research/types';

/** Stored reports, newest first. Each row opens its report. */

const STATUS: Record<ReportStatus, { label: string; icon: LucideIcon; tone: string }> = {
  running: { label: 'Running', icon: Loader2, tone: 'text-accent' },
  complete: { label: 'Complete', icon: CheckCircle2, tone: 'text-accent-cool' },
  partial: { label: 'Unfinished', icon: AlertTriangle, tone: 'text-warn' },
  failed: { label: 'Failed', icon: XCircle, tone: 'text-danger' },
};

export function ResearchList({ reports }: { reports: ResearchSummary[] }) {
  return (
    <div>
      {reports.length === 0 ? (
        <p className="text-sm text-ink-400">No reports yet. Ask above, or ask the agent in Code to research something.</p>
      ) : (
        <ul className="divide-y divide-ink-700 border-y border-ink-700">
          {reports.map((r) => {
            const waits = r.status === 'running' && r.stage === 'plan_ready';
            const meta = waits ? { label: 'Check the plan', icon: ListChecks, tone: 'text-warn' } : STATUS[r.status];
            const Icon = meta.icon;
            return (
              <li key={r.id}>
                <Link href={`/research/${r.id}`} className="flex min-h-11 flex-col gap-1 py-3 hover:bg-ink-900">
                  <span className="text-sm font-medium text-ink-100">{r.title}</span>
                  <span className="flex flex-wrap items-center gap-3 text-xs text-ink-400">
                    <span className={`inline-flex items-center gap-1 ${meta.tone}`}>
                      <Icon size={14} aria-hidden className={r.status === 'running' && !waits ? 'animate-spin motion-reduce:animate-none' : undefined} />
                      {meta.label}
                    </span>
                    <span>{new Date(r.createdAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
                    {r.sourceCount ? <span>{r.sourceCount} {r.sourceCount === 1 ? 'page' : 'pages'} read</span> : null}
                    {r.parentId ? <span>Follow-up</span> : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

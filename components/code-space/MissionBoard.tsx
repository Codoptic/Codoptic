'use client';

import type { AgentRunFeedEntry } from '@/lib/code-space/core';

interface MissionPackage {
  role: string;
  goal: string;
  status: string;
}

interface MissionBoardProps {
  runFeed?: AgentRunFeedEntry[];
}

export function MissionBoard({ runFeed = [] }: MissionBoardProps) {
  const coworking = runFeed.filter((entry) => /coworking|Mission board|Deliverable|Hook /.test(`${entry.id} ${entry.title}`));
  if (!coworking.length) return null;

  const latestPhase = [...coworking].reverse().find((entry) => entry.title.startsWith('Coworking phase:'))?.title.replace('Coworking phase: ', '') ?? 'intake';
  const graph = [...coworking].reverse().find((entry) => entry.title.startsWith('Mission board ready') || entry.title.startsWith('Mission board created'));
  const packages = parsePackages(graph?.detail, graph?.title);
  const blockers = coworking.filter((entry) => entry.status === 'warning').slice(-3);
  const evidence = coworking.filter((entry) => entry.status === 'success').slice(-4);

  // With nothing handed out, held up or proved there is nothing to say that the run line does not.
  if (!packages.length && !blockers.length && !evidence.length) return null;

  return (
    <section className="mb-3 rounded-lg border border-ink-700 bg-ink-900 px-3 py-2 font-sans">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-[13px] font-semibold text-ink-400">Mission Board</div>
          <div className="mt-0.5 text-[13px] font-medium text-ink-200">Phase: {latestPhase}</div>
        </div>
        <div className="rounded-full border border-ink-700 px-2 py-0.5 text-[13px] text-ink-400">
          {packages.length} package{packages.length === 1 ? '' : 's'}
        </div>
      </div>

      {packages.length ? (
        <div className="mt-2 grid gap-1.5">
          {packages.slice(0, 5).map((pkg, index) => (
            <div key={`${index}:${pkg.role}:${pkg.goal}`} className="rounded border border-ink-700 bg-ink-900 px-2 py-1.5">
              <div className="flex items-center justify-between gap-2 text-[13px]">
                <span className="font-medium text-ink-200">{pkg.role}</span>
                <span className="text-ink-400">{pkg.status || 'ready'}</span>
              </div>
              <div className="mt-0.5 text-[13px] leading-4 text-ink-400">{pkg.goal}</div>
            </div>
          ))}
        </div>
      ) : null}

      {blockers.length ? (
        <div className="mt-2 rounded border border-ink-700 bg-ink-900 px-2 py-1.5 text-[13px] leading-4 text-danger">
          {blockers[blockers.length - 1]?.detail || blockers[blockers.length - 1]?.title}
        </div>
      ) : null}

      {evidence.length ? (
        <div className="mt-2 text-[13px] leading-4 text-ink-400">
          Latest evidence: {evidence.map((entry) => entry.title).join(' | ')}
        </div>
      ) : null}
    </section>
  );
}

function parsePackages(detail?: string, title?: string): MissionPackage[] {
  const fromTitle = title?.match(/Mission board ready \((\d+) package/)?.[1];
  if (detail?.includes(':') && detail.includes(';')) {
    return detail
      .split(';')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [role, ...rest] = part.split(':');
        return { role: role?.trim() || 'agent', goal: rest.join(':').trim() || part, status: 'ready' };
      });
  }
  const count = Number(fromTitle ?? 0);
  if (!count) return [];
  return Array.from({ length: Math.min(count, 5) }, (_, index) => ({
    role: 'package',
    goal: detail || `Work package ${index + 1}`,
    status: 'ready',
  }));
}

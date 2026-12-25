'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Dialog, Tooltip } from '@/components/ui';
import {
  getDailyTokens,
  getSessionTokens,
  getTokenLimits,
  getWeeklyTokens,
  saveTokenLimits,
  type TokenUsageLimits,
} from '@/lib/code-space/tokenUsage';

interface UsageSnapshot {
  session: number;
  daily: number;
  weekly: number;
  limits: TokenUsageLimits;
}

function usagePct(used: number, limit: number): number {
  if (limit <= 0) return 0;
  return Math.min(100, (used / limit) * 100);
}

function usageStroke(pct: number): string {
  if (pct >= 90) return 'rgb(var(--danger))';
  if (pct >= 70) return 'rgb(var(--accent-warm))';
  return 'rgb(var(--accent-cool))';
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

interface RingProps {
  pct: number;
  size?: number;
  strokeWidth?: number;
}

function Ring({ pct, size = 13, strokeWidth = 2 }: RingProps) {
  const r = (size - strokeWidth) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - pct / 100);
  const color = usageStroke(pct);
  return (
    <svg width={size} height={size} style={{ transform: 'rotate(-90deg)' }} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgb(var(--ink-700))" strokeWidth={strokeWidth} />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeDasharray={circ}
        strokeDashoffset={offset}
        strokeLinecap="round"
      />
    </svg>
  );
}

interface UsageRowProps {
  label: string;
  used: number;
  limit: number;
}

function UsageRow({ label, used, limit }: UsageRowProps) {
  const pct = usagePct(used, limit);
  const color = usageStroke(pct);
  return (
    <div>
      <div className="mb-0.5 flex items-center justify-between gap-3">
        <span className="text-ink-400">{label}</span>
        <span className="text-ink-200">
          {formatTokens(used)}&nbsp;/&nbsp;{formatTokens(limit)}
        </span>
      </div>
      <div className="h-1 w-full overflow-hidden rounded-full bg-ink-700">
        <div
          className="h-full rounded-full transition-[width] duration-300"
          style={{ width: `${pct}%`, backgroundColor: color }}
        />
      </div>
    </div>
  );
}

export function TokenUsageSpinbar() {
  const [open, setOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<UsageSnapshot | null>(null);
  const [limitDraft, setLimitDraft] = useState({ session: '', daily: '', weekly: '' });

  const refresh = useCallback(() => {
    const limits = getTokenLimits();
    setSnapshot({
      session: getSessionTokens(),
      daily: getDailyTokens(),
      weekly: getWeeklyTokens(),
      limits,
    });
    setLimitDraft({
      session: String(limits.session),
      daily: String(limits.daily),
      weekly: String(limits.weekly),
    });
  }, []);

  // Initial load + periodic refresh while open
  useEffect(() => {
    refresh();
  }, [refresh]);

  useEffect(() => {
    if (!open) return;
    refresh();
    const id = setInterval(refresh, 4000);
    return () => clearInterval(id);
  }, [open, refresh]);

  function handleLimitChange(key: 'session' | 'daily' | 'weekly', value: string) {
    const updated = { ...limitDraft, [key]: value };
    setLimitDraft(updated);
    const parsed = {
      session: parseInt(updated.session, 10) || 10_000_000,
      daily: parseInt(updated.daily, 10) || 10_000_000,
      weekly: parseInt(updated.weekly, 10) || 50_000_000,
    };
    saveTokenLimits(parsed);
    setSnapshot((prev) => prev ? { ...prev, limits: parsed } : prev);
  }

  const maxPct = snapshot
    ? Math.max(
        usagePct(snapshot.session, snapshot.limits.session),
        usagePct(snapshot.daily, snapshot.limits.daily),
        usagePct(snapshot.weekly, snapshot.limits.weekly),
      )
    : 0;

  return (
    <>
      <Tooltip text="Token use">
        <button
          type="button"
          aria-label={`Token use, ${Math.round(maxPct)}% of a limit`}
          onClick={() => {
            refresh();
            setOpen(true);
          }}
          className="ui-target flex h-9 w-9 items-center justify-center rounded-md hover:bg-ink-800"
        >
          <Ring pct={maxPct} size={16} />
        </button>
      </Tooltip>
      {open && snapshot && (
        <Dialog title="Token use" description="Your own limits, for a warning colour. They do not stop a run." width={420} onClose={() => setOpen(false)}>
          <div className="space-y-4">
            {(['session', 'daily', 'weekly'] as const).map((key) => (
              <div key={key}>
                <UsageRow label={{ session: 'This session', daily: 'Today', weekly: 'This week' }[key]} used={snapshot[key]} limit={snapshot.limits[key]} />
                <label className="mt-1.5 flex items-center gap-2 text-[13px] text-ink-400">
                  Limit
                  <input type="number" min="1" value={limitDraft[key]} onChange={(event) => handleLimitChange(key, event.target.value)} className="h-8 w-36 rounded-md border border-ink-700 bg-ink-950 px-2 tabular-nums text-ink-100" />
                </label>
              </div>
            ))}
          </div>
        </Dialog>
      )}
    </>
  );
}

'use client';

import React from 'react';

/**
 * A card in the run's chat with one button to the Plugins page: "Connect Neon" for an app that is not connected, or
 * "Sign in again" for one whose sign-in ended. The link is always to this app's own page, built by the runtime.
 */
export function AppActionCard({
  title,
  detail,
  action,
  status,
}: {
  title: string;
  detail?: string;
  action: { label: string; href: string };
  status?: 'running' | 'success' | 'error' | 'warning' | 'pending';
}) {
  const tone = status === 'warning' || status === 'error' ? 'border-warn/40' : 'border-ink-700';
  return (
    <div className={`min-w-0 max-w-full rounded-md border ${tone} bg-ink-900 px-3 py-2 font-sans text-[13px] leading-5 text-ink-200`}>
      <div className="break-words font-medium text-ink-100">{title}</div>
      {detail ? <div className="mt-0.5 break-words text-ink-400">{detail}</div> : null}
      <a
        href={action.href}
        className="mt-2 inline-flex items-center rounded border border-ink-600 px-2.5 py-1 text-[12px] font-medium text-ink-100 hover:bg-ink-850"
      >
        {action.label}
      </a>
    </div>
  );
}

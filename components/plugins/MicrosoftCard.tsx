'use client';

import { Dialog } from '@/components/ui';
import { APPS } from '@/lib/microsoft/scopes';
import { NOT_TRIED_SHORT, appLabels, cardLine, cardState, CARD_WORDS } from '@/lib/microsoft/cardState';
import { MonogramTile } from './PluginCard';
import { MicrosoftSetUp } from './MicrosoftSetUp';
import { useEffect, useState } from 'react';
import { useMicrosoftStatus } from './microsoftClient';

const TONE: Record<string, string> = { good: 'text-accent-cool', warn: 'text-warn', danger: 'text-danger', quiet: 'text-ink-400', accent: 'text-accent' };

/**
 * The one Microsoft 365 card on the Plugins page, beside Google's. It says "Not tried with a real account yet" in plain sight; the sheet
 * it opens holds the set-up steps and the switches. It uses the page's card look (MonogramTile) and its sheet (Dialog).
 */
export function MicrosoftCard({ open, onOpen, onClose }: { open: boolean; onOpen: () => void; onClose: () => void }) {
  const { status, problem, load } = useMicrosoftStatus();
  const [extra, setExtra] = useState<{ waiting?: boolean }>({});
  // A sign-in that has failed is no longer waiting: the card shows the failure instead.
  const waiting = extra.waiting === true && status?.connected !== true && !status?.lastFailure;
  // A sign-in finishes in the browser, so coming back to this window reads the result.
  useEffect(() => {
    if (!waiting) return;
    const look = () => void load();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [waiting, load]);
  const input = status
    ? { configured: status.configured, connected: status.connected, ended: status.ended, lastFailure: status.lastFailure, account: status.account, needsSignIn: status.needsSignIn, waiting }
    : { configured: false, connected: false, waiting: false };
  const state = cardState(input);
  const tic = status?.use?.tic === true;
  const code = status?.use?.code === true;
  const on = APPS.filter((app) => status?.apps?.[app] === true);
  const usedBy = [tic && 'Tic', code && 'Code'].filter(Boolean).join(' / ');
  const purpose = problem ?? (status ? `${on.length ? appLabels(on) : 'No apps on'} · ${usedBy ? `Used by: ${usedBy}` : 'Not used yet'}` : 'Checking Microsoft 365…');

  return (
    <>
      <button
        type="button"
        data-card
        data-kind="microsoft"
        data-id="microsoft"
        onClick={onOpen}
        aria-haspopup="dialog"
        className="ui-target group flex min-h-[72px] w-full min-w-0 items-center gap-3 rounded-xl border border-ink-700 bg-ink-900 p-3 text-left transition-colors duration-150 hover:bg-ink-850 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        <MonogramTile id="microsoft" name="Microsoft 365" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-ink-100">Microsoft 365</span>
          <span className="line-clamp-2 block break-words text-[13px] leading-5 text-ink-400">{purpose}</span>
          <span className="mt-0.5 block text-[12px] leading-4 text-warn">{NOT_TRIED_SHORT}</span>
          <span className={`mt-0.5 flex items-center gap-1.5 text-[13px] font-medium ${TONE[CARD_WORDS[state].tone]}`}>
            <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-current" />
            {status ? cardLine(input) : 'Checking Microsoft 365…'}
          </span>
        </span>
        <span className="shrink-0 rounded-md px-2.5 py-1 text-[13px] font-medium text-ink-300 group-hover:text-ink-100">Manage</span>
      </button>
      {open && (
        <Dialog title="Microsoft 365" description="Outlook mail and calendar, Teams, OneDrive and SharePoint. One sign-in for all of them." onClose={() => { void load(); onClose(); }} width={640}>
          <MicrosoftSetUp onState={(patch) => setExtra((previous) => ({ ...previous, ...patch }))} />
        </Dialog>
      )}
    </>
  );
}

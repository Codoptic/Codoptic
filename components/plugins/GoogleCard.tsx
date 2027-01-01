'use client';

import { Dialog } from '@/components/ui';
import { appLabels, CARD_WORDS, cardLine, cardState, usedByWords } from '@/lib/google/cardState';
import { APPS } from '@/lib/google/scopes';
import { MonogramTile } from './PluginCard';
import { GoogleSetUp } from './GoogleSetUp';
import { useEffect, useState } from 'react';
import { useGoogleStatus } from './googleClient';

const TONE: Record<string, string> = { good: 'text-accent-cool', warn: 'text-warn', danger: 'text-danger', quiet: 'text-ink-400', accent: 'text-accent' };

/**
 * The one Google card on the Plugins page. It shows one state word and which of Tic and Code may use Google; the sheet it opens holds
 * everything else. It uses the page's own card look (MonogramTile) and its sheet (Dialog).
 */
export function GoogleCard({ open, onOpen, onClose }: { open: boolean; onOpen: () => void; onClose: () => void }) {
  const { status, problem, load } = useGoogleStatus();
  // What the sheet reports: a sign-in in the browser that is waiting, and a check that could not reach Google.
  const [extra, setExtra] = useState<{ waiting?: boolean; unreachable?: boolean }>({});
  const waiting = extra.waiting === true && status?.connected !== true;
  // A sign-in finishes in the browser, so coming back to this window reads the result.
  useEffect(() => {
    if (!waiting) return;
    const look = () => void load();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [waiting, load]);
  const input = status
    ? { ...status, waiting, unreachable: extra.unreachable === true, needsSignIn: status.needsSignIn }
    : { configured: false, connected: false, waiting: false };
  const state = cardState(input);
  const tic = status?.use?.tic === true;
  const code = status?.use?.code === true;
  const on = APPS.filter((app) => status?.apps?.[app] === true);
  const usedBy = usedByWords({ connected: status?.connected === true, tic, code });
  // A sign-in that failed is said on the card until the next try or a success; it is never left as "Not connected" in silence.
  const failed = status && !status.connected && status.lastFailure ? status.lastFailure : undefined;
  const purpose = problem ?? (failed ? `The last sign-in did not work. ${failed}` : status ? `${on.length ? appLabels(on) : 'No apps on'} · ${usedBy ? `Used by: ${usedBy}` : 'Not used yet'}` : 'Checking Google…');

  return (
    <>
      <button
        type="button"
        data-card
        data-kind="google"
        data-id="google"
        onClick={onOpen}
        aria-haspopup="dialog"
        className="ui-target group flex min-h-[72px] w-full min-w-0 items-center gap-3 rounded-xl border border-ink-700 bg-ink-900 p-3 text-left transition-colors duration-150 hover:bg-ink-850 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        <MonogramTile id="google" name="Google" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium text-ink-100">Google</span>
          <span className="line-clamp-2 block break-words text-[13px] leading-5 text-ink-400">{purpose}</span>
          <span className={`mt-0.5 flex items-center gap-1.5 text-[13px] font-medium ${TONE[CARD_WORDS[state].tone]}`}>
            <span aria-hidden className="inline-block h-2 w-2 rounded-full bg-current" />
            {status ? cardLine({ ...input }) : 'Checking Google…'}
          </span>
        </span>
        <span className="shrink-0 rounded-md px-2.5 py-1 text-[13px] font-medium text-ink-300 group-hover:text-ink-100">Manage</span>
      </button>
      {open && (
        <Dialog title="Google" description="Gmail, Calendar, Drive, Docs, Sheets and Slides. One sign-in for all of them." onClose={() => { void load(); onClose(); }} width={640}>
          {/* The card behind the sheet reads the status the sheet reads, so a change (Google ending the sign-in) shows without closing it (V5_E point 4). */}
          <GoogleSetUp onState={(patch) => setExtra((previous) => ({ ...previous, ...patch }))} onStatus={() => void load()} />
        </Dialog>
      )}
    </>
  );
}

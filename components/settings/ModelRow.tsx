'use client';

import Link from 'next/link';
import { Pencil } from 'lucide-react';
import { Tooltip } from '@/components/ui';
import { useDiagramStore } from '@/lib/state/store';
import { STATUS_WORDS, modelInUse, providerInfo, providerStatus, type ProviderStatus } from './providerCatalog';

const TONE: Record<ProviderStatus, string> = {
  ready: 'text-accent-cool',
  'needs-key': 'text-warn',
  unreachable: 'text-danger',
  untested: 'text-ink-400',
};

/**
 * One quiet line that says which model the next run uses. Provider, model and key are set in
 * Settings, so generation pages and the Fix panel show this row instead of the whole provider block.
 */
export function ModelRow() {
  const provider = useDiagramStore((s) => s.provider);
  const check = useDiagramStore((s) => s.providerChecks[provider.provider]);
  const status = providerStatus(provider, check);
  const info = providerInfo(provider.provider);
  const model = modelInUse(provider);
  const blocked = status === 'needs-key' || status === 'unreachable';

  return (
    <div className="rounded-lg border border-ink-700 bg-ink-850 px-3 py-2 text-[13px]" role="group" aria-label="Model for this run">
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="shrink-0 text-ink-400">Model</span>
        <span className="min-w-[9rem] flex-1 truncate text-ink-100">
          {info.label} · <span className="font-mono">{model}</span>
        </span>
        <span className={`shrink-0 ${TONE[status]}`}>{STATUS_WORDS[status]}</span>
        <Tooltip text="Change model in Settings">
          <Link
            href="/settings#models"
            aria-label="Change model in Settings"
            className="ui-target inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-accent-warm hover:bg-accent-warm/15"
          >
            <Pencil size={16} strokeWidth={1.9} aria-hidden />
          </Link>
        </Tooltip>
      </div>
      {blocked && (
        <p className="mt-2 text-ink-300">
          No key is ready for {info.label}. Add one in{' '}
          <Link href="/settings#models" className="text-accent underline-offset-2 hover:underline">
            Settings, Models and keys
          </Link>
          {info.envVar ? (
            <>
              , or set {info.envVar} in .env.local and check it again.
            </>
          ) : (
            '.'
          )}
        </p>
      )}
    </div>
  );
}

'use client';

import { FileText, X } from 'lucide-react';
import { IconButton } from '@/components/ui';
import type { DraftAttachment } from './attachDraft';

/** The files and pictures waiting to go with the next message, each removable. Nothing here is sent until the message is. */
export function AttachTray({ items, error, busy, onRemove }: { items: DraftAttachment[]; error: string | null; busy: boolean; onRemove: (id: string) => void }) {
  if (!items.length && !error && !busy) return null;
  return (
    <div className="mb-2 flex min-w-0 flex-col gap-2">
      {items.length > 0 && (
        <ul aria-label="Files for this message" className="flex flex-wrap gap-2">
          {items.map((item) => (
            <li key={item.id} className={item.previewUrl ? 'relative h-20 w-20 overflow-hidden rounded-xl border border-ink-600 bg-ink-900' : 'flex max-w-full items-center gap-1 rounded-xl border border-ink-600 bg-ink-900 py-0.5 pl-2.5'}>
              {item.previewUrl ? (
                <img src={item.previewUrl} width={80} height={80} alt={item.name} className="h-full w-full object-cover" />
              ) : (
                <>
                  <FileText size={16} aria-hidden className="shrink-0 text-ink-400" />
                  <span className="min-w-0 truncate text-[14px] text-ink-200">{item.name}</span>
                  <span className="shrink-0 text-[13px] text-ink-400">{item.kb} KB</span>
                </>
              )}
              <IconButton
                icon={X}
                label={`Remove ${item.name}`}
                tip="Remove"
                className={item.previewUrl ? 'absolute right-0 top-0 !h-11 !w-11 bg-ink-950/80' : '!h-11 !w-11'}
                onClick={() => onRemove(item.id)}
              />
            </li>
          ))}
        </ul>
      )}
      <p aria-live="polite" className="text-[13px] leading-[18px] text-ink-400">
        {busy ? 'Reading the files…' : items.length ? 'Read on this Mac. Only the model on this Mac reads them.' : ''}
      </p>
      {error && <p role="alert" className="text-[13px] leading-[18px] text-danger">{error}</p>}
    </div>
  );
}

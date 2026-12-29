'use client';

import { Check, CornerDownRight, Pencil, Trash2, X, Zap } from 'lucide-react';
import { useState } from 'react';
import { IconButton } from '@/components/ui';
import { Words } from './parts';
import type { RunView } from '@/lib/remote/types';

/** Messages the agent has not read yet. Until its next step each can be changed, taken back or sent in at once. */
export function Queued({ items, disabled, onAct }: { items: NonNullable<RunView['queued']>; disabled: boolean; onAct: (body: { id: string; to: 'edit' | 'remove' | 'now'; text?: string }) => Promise<boolean> }) {
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  return (
    <ul aria-label="Waiting for the agent’s next step" className="space-y-1">
      {items.map((item) => (
        <li key={item.id} className="flex items-center gap-1 rounded-xl border border-ink-700 pl-3 focus-within:border-accent">
          {editing?.id === item.id ? (
            <>
              <input autoFocus value={editing.text} maxLength={8_000} aria-label="Change your message" onChange={(event) => setEditing({ id: item.id, text: event.target.value })} className="h-11 min-w-0 flex-1 bg-transparent text-base text-ink-100 !outline-none" />
              <IconButton icon={Check} label="Save" tone="go" className="!h-11 !w-11" disabled={disabled || !editing.text.trim()} onClick={() => void onAct({ id: item.id, to: 'edit', text: editing.text.trim() }).then((ok) => ok && setEditing(null))} />
              <IconButton icon={X} label="Leave it as it was" className="!h-11 !w-11" onClick={() => setEditing(null)} />
            </>
          ) : (
            <>
              <CornerDownRight size={16} aria-hidden className="shrink-0 text-ink-500" />
              <div className="line-clamp-2 min-w-0 flex-1 break-words py-1.5 text-sm leading-5 text-ink-200"><Words text={item.text} asTyped /></div>
              <IconButton icon={Zap} label="Send it in now" tone="go" className="!h-11 !w-11" disabled={disabled} onClick={() => void onAct({ id: item.id, to: 'now' })} />
              <IconButton icon={Pencil} label="Edit" className="!h-11 !w-11" disabled={disabled} onClick={() => setEditing({ id: item.id, text: item.text })} />
              <IconButton icon={Trash2} label="Take it back" tone="stop" className="!h-11 !w-11" disabled={disabled} onClick={() => void onAct({ id: item.id, to: 'remove' })} />
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

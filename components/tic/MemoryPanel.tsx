'use client';

import { Lock, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Button, IconButton } from '@/components/ui';
import { field } from '@/components/ui/Field';
import type { MemoryItem, TicProfile } from '@/lib/tic/types';
import { EmptyNote, type Act } from './shared';

/** What Tic remembers. The person can change or forget any of it. */
export function MemoryPanel({ tic, memory, live, act }: { tic: TicProfile; memory: MemoryItem[]; live: boolean; act: Act }) {
  if (memory.length === 0) {
    return <EmptyNote>Tic remembers what you tell it, and what you confirm. Nothing is stored yet. Try: “Remember that I like the 7 am train.”</EmptyNote>;
  }
  return (
    <ul aria-label="Memory" className="space-y-3">
      {memory.map((item) => <MemoryRow key={item.id} tic={tic} item={item} live={live} act={act} />)}
    </ul>
  );
}

function MemoryRow({ tic, item, live, act }: { tic: TicProfile; item: MemoryItem; live: boolean; act: Act }) {
  const [editing, setEditing] = useState(false);
  const [words, setWords] = useState(item.text);
  const [forgetting, setForgetting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    if (!words.trim()) { setProblem('Write something, or forget it instead.'); return; }
    setBusy(true);
    const reply = await act({ do: 'memory.edit', tic: tic.id, id: item.id, text: words.trim() });
    setBusy(false);
    if (reply.ok) setEditing(false);
    else setProblem(reply.error);
  };
  const forget = async () => {
    setBusy(true);
    const reply = await act({ do: 'memory.forget', tic: tic.id, id: item.id });
    setBusy(false);
    if (!reply.ok) setProblem(reply.error);
  };

  return (
    <li className="rounded-2xl border border-ink-700 p-3.5">
      {editing ? (
        <div className="space-y-2">
          <label className="block">
            <span className="sr-only">Change this memory</span>
            <textarea value={words} onChange={(event) => setWords(event.target.value)} rows={3} maxLength={2000} className={`${field} block min-h-11 w-full resize-y py-2`} />
          </label>
          <div className="flex justify-end gap-2">
            <Button className="min-h-11" onClick={() => { setEditing(false); setWords(item.text); setProblem(null); }} disabled={busy}>Cancel</Button>
            <Button tone="good" filled className="min-h-11" busy={busy} onClick={() => void save()}>Save</Button>
          </div>
        </div>
      ) : (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <p className="break-words text-base leading-6 text-ink-100">{item.text}</p>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 text-[13px] leading-5 text-ink-400">
              <span>{item.origin === 'you' ? 'You told Tic' : 'Tic noted this'}</span>
              {item.private && <span className="inline-flex items-center gap-1"><Lock size={12} aria-hidden />Only read on this Mac</span>}
            </p>
          </div>
          <IconButton icon={Pencil} label={`Change: ${item.text}`} tip="Change" tone="change" className="!h-11 !w-11 shrink-0" disabled={!live || busy} onClick={() => { setWords(item.text); setEditing(true); }} />
          <IconButton icon={Trash2} label={`Forget: ${item.text}`} tip="Forget" tone="stop" className="!h-11 !w-11 shrink-0" disabled={!live || busy} onClick={() => setForgetting(true)} />
        </div>
      )}
      {forgetting && !editing && (
        <div className="mt-3 flex flex-wrap items-center justify-end gap-2 border-t border-ink-700 pt-3">
          <span className="mr-auto text-[15px] text-ink-200">Forget this?</span>
          <Button className="min-h-11" onClick={() => setForgetting(false)} disabled={busy}>Keep it</Button>
          <Button tone="stop" filled className="min-h-11" busy={busy} onClick={() => void forget()}>Forget</Button>
        </div>
      )}
      {problem && <p role="alert" className="mt-2 text-[13px] text-danger">{problem}</p>}
    </li>
  );
}

'use client';

import { Check, Copy, FoldVertical, GitFork, Minimize2, Pencil, Send } from 'lucide-react';
import { useState } from 'react';
import { Button, Dialog, IconButton } from '@/components/ui';
import type { ActResult } from '@/lib/remote/types';
import { send } from './connection';

const QUIET = '!h-11 !w-11 !text-ink-400';

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle');
  const copy = () => navigator.clipboard.writeText(text).then(() => setState('done'), () => setState('failed')).finally(() => setTimeout(() => setState('idle'), 2_000));
  return <><IconButton icon={state === 'done' ? Check : Copy} label={label} tip={label} className={QUIET} onClick={() => void copy()} />{state !== 'idle' && <span role="status" className="self-center text-[13px] text-ink-400">{state === 'done' ? 'Copied' : 'Not copied'}</span>}</>;
}

/** Which message is being changed or branched from, by the run that answered it. */
export interface FromMessage { kind: 'edit' | 'branch' | 'shorten-up' | 'shorten-from'; runId: string; text: string; files?: number; role?: 'user' | 'assistant' }

export function MessageActions({ text, mine, runId, sessionRunId, busy, files, onFrom }: { text: string; mine: boolean; /** Set when the session can go back to this message, or branch after it. */ runId?: string; /** Set on every message of a conversation that can be shortened. */ sessionRunId?: string; busy: boolean; files?: number; onFrom: (from: FromMessage) => void }) {
  const role = mine ? 'user' as const : 'assistant' as const;
  return (
    <>
      <CopyButton text={text} />
      {sessionRunId && <IconButton icon={Minimize2} label="Shorten up to here" tip="Shorten up to here" className={QUIET} disabled={busy} onClick={() => onFrom({ kind: 'shorten-up', runId: sessionRunId, text, role })} />}
      {sessionRunId && <IconButton icon={FoldVertical} label="Shorten from here" tip="Shorten from here" className={QUIET} disabled={busy} onClick={() => onFrom({ kind: 'shorten-from', runId: sessionRunId, text, role })} />}
      {runId && mine && <IconButton icon={Pencil} label="Go back here and edit" tip="Go back here and edit" className={QUIET} disabled={busy} onClick={() => onFrom({ kind: 'edit', runId, text, files })} />}
      {runId && !mine && <IconButton icon={GitFork} label="Branch from here" tip="Branch from here" className={QUIET} disabled={busy} onClick={() => onFrom({ kind: 'branch', runId, text: '' })} />}
    </>
  );
}

export function FromMessageSheet({ from, live, onClose, onSaid }: { from: FromMessage; live: boolean; onClose: () => void; onSaid: (result: ActResult) => void }) {
  const [text, setText] = useState(from.text);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const edit = from.kind === 'edit';
  const shorten = from.kind === 'shorten-up' || from.kind === 'shorten-from';
  const go = async () => {
    setBusy(true);
    setError(null);
    const result = shorten
      ? await send('act', { do: 'compact', runId: from.runId, cut: { side: from.kind === 'shorten-up' ? 'upTo' : 'from', role: from.role ?? 'user', text: from.text } })
      : await send('act', { do: from.kind, runId: from.runId, text: text.trim() });
    setBusy(false);
    if (!result.ok) return setError(result.said);
    onSaid(result);
    onClose();
  };
  const title = shorten ? (from.kind === 'shorten-from' ? 'Shorten from here' : 'Shorten up to here') : edit ? 'Go back and edit' : 'Branch from here';
  return (
    <Dialog title={title} onClose={onClose} actions={<div className="flex w-full gap-3"><Button className="flex-1" disabled={busy} onClick={onClose}>Cancel</Button><Button icon={shorten ? Minimize2 : edit ? Send : GitFork} tone={edit ? 'warn' : 'go'} filled className="flex-[2]" busy={busy} disabled={!live || (!shorten && !text.trim())} onClick={() => void go()}>{shorten ? 'Shorten' : edit ? 'Go back and send' : 'Start branch'}</Button></div>}>
      <div className="space-y-3 text-base leading-6">
        <p className="text-ink-200">{shorten ? (from.kind === 'shorten-from' ? 'What came before this message stays word for word. This message and what follows become a summary. The files stay as they are.' : 'What came before this message becomes a summary. This message and what follows stay word for word. The files stay as they are.') : edit ? 'Project files go back to how they were before this message. Everything after it leaves the session.' : 'A new session starts with everything up to here. This one and your files stay as they are.'}</p>
        {!shorten && (
          <label className="block">
            <span className="mb-1.5 block font-medium text-ink-100">{edit ? 'Your message' : 'What should it do instead?'}</span>
            <textarea data-autofocus value={text} rows={6} maxLength={8_000} onChange={(event) => setText(event.target.value)} className="block max-h-[40dvh] w-full rounded-xl border border-ink-600 bg-ink-950 px-3.5 py-3 text-base text-ink-100 [field-sizing:content]" />
          </label>
        )}
        {Boolean(from.files) && edit && <p className="text-sm text-warn">What you had attached is not sent again.</p>}
        {!live && <p role="status" className="text-warn">No connection to your Mac.</p>}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </Dialog>
  );
}

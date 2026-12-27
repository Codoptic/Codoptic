'use client';

import { Check, Copy, GitFork, Pencil, Send } from 'lucide-react';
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
export interface FromMessage { kind: 'edit' | 'branch'; runId: string; text: string; files?: number }

export function MessageActions({ text, mine, runId, busy, files, onFrom }: { text: string; mine: boolean; /** Set when the session can go back to this message, or branch after it. */ runId?: string; busy: boolean; files?: number; onFrom: (from: FromMessage) => void }) {
  return (
    <>
      <CopyButton text={text} />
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
  const go = async () => {
    setBusy(true);
    setError(null);
    const result = await send('act', { do: from.kind, runId: from.runId, text: text.trim() });
    setBusy(false);
    if (!result.ok) return setError(result.said);
    onSaid(result);
    onClose();
  };
  return (
    <Dialog title={edit ? 'Go back and edit' : 'Branch from here'} onClose={onClose} actions={<div className="flex w-full gap-3"><Button className="flex-1" disabled={busy} onClick={onClose}>Cancel</Button><Button icon={edit ? Send : GitFork} tone={edit ? 'warn' : 'go'} filled className="flex-[2]" busy={busy} disabled={!live || !text.trim()} onClick={() => void go()}>{edit ? 'Go back and send' : 'Start branch'}</Button></div>}>
      <div className="space-y-3 text-base leading-6">
        <p className="text-ink-200">{edit ? 'Project files go back to how they were before this message. Everything after it leaves the session.' : 'A new session starts with everything up to here. This one and your files stay as they are.'}</p>
        <label className="block">
          <span className="mb-1.5 block font-medium text-ink-100">{edit ? 'Your message' : 'What should it do instead?'}</span>
          <textarea data-autofocus value={text} rows={6} maxLength={8_000} onChange={(event) => setText(event.target.value)} className="block max-h-[40dvh] w-full rounded-xl border border-ink-600 bg-ink-950 px-3.5 py-3 text-base text-ink-100 [field-sizing:content]" />
        </label>
        {Boolean(from.files) && edit && <p className="text-sm text-warn">What you had attached is not sent again.</p>}
        {!live && <p role="status" className="text-warn">No connection to your Mac.</p>}
        {error && <p role="alert" className="text-danger">{error}</p>}
      </div>
    </Dialog>
  );
}

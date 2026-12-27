'use client';

import { Gauge, Repeat, Rows3, RotateCcw, Shrink } from 'lucide-react';
import { useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import { loopRequest } from '@/lib/code-space/client/appCommands';
import type { ActResult, RunView } from '@/lib/remote/types';
import { send } from './connection';

const ROW = 'flex min-h-14 w-full items-center gap-3.5 rounded-xl px-3 text-left text-base text-ink-100 active:bg-ink-800 disabled:opacity-50';

/**
 * The slash commands that make sense on a phone, each done the same way as on the Mac: compact asks the Mac, loop sends the
 * same request, and the others open what is already on the phone.
 */
export function CommandSheet({ run, live, usage, onClose, onChanges, onSaid }: { run: RunView; live: boolean; usage: string; onClose: () => void; onChanges: () => void; onSaid: (result: ActResult) => void }) {
  const [step, setStep] = useState<'list' | 'loop' | 'usage'>('list');
  const [every, setEvery] = useState('');
  const [job, setJob] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run1 = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError(null);
    const result = await send('act', body);
    setBusy(false);
    if (result.ok) {
      onSaid(result);
      onClose();
    } else setError(result.said);
  };
  const newHere = () => {
    // The same place as opening New session from the list, with this project chosen.
    history.pushState(null, '', `/phone?new=1&project=${encodeURIComponent(run.project)}`);
    window.dispatchEvent(new PopStateEvent('popstate'));
    onClose();
  };
  const loop = () => {
    const minutes = every.trim();
    if (minutes && !/^\d{1,4}$/.test(minutes)) return setError('Write the minutes as a number, or leave it empty.');
    const words = loopRequest(`${minutes ? `${minutes}m ` : ''}${job.trim()}`);
    if (!words) return setError('Say what to repeat.');
    void run1({ do: 'say', runId: run.runId, text: words });
  };

  if (step === 'usage') return <Dialog title="Usage" onClose={onClose} actions={<Button className="min-h-11 w-full" onClick={() => setStep('list')}>Back</Button>}><p className="text-base leading-6 text-ink-200">{usage}</p></Dialog>;
  if (step === 'loop') return (
    <Dialog title="Repeat a request" description="The agent does it again, and says what it found, until you stop it or nothing is left." onClose={onClose} actions={<div className="flex w-full gap-3"><Button className="min-h-11 flex-1" onClick={() => setStep('list')}>Back</Button><Button tone="go" filled className="min-h-11 flex-1" busy={busy} disabled={!live || !job.trim()} onClick={loop}>Start repeating</Button></div>}>
      <div className="space-y-4">
        <label className="block text-sm font-medium text-ink-200">Every how many minutes (empty: the agent chooses)<input inputMode="numeric" value={every} maxLength={4} onChange={(event) => setEvery(event.target.value)} className="mt-1.5 h-12 w-full rounded-xl border border-ink-600 bg-ink-950 px-3.5 text-base text-ink-100" /></label>
        <label className="block text-sm font-medium text-ink-200">What to repeat<textarea value={job} maxLength={2_000} rows={3} onChange={(event) => setJob(event.target.value)} className="mt-1.5 block w-full resize-none rounded-xl border border-ink-600 bg-ink-950 px-3.5 py-2.5 text-base text-ink-100" /></label>
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      </div>
    </Dialog>
  );
  return (
    <Dialog title="Commands" description="Things to do with this conversation from the phone." onClose={onClose}>
      <div className="-mx-3 -my-1">
        <button type="button" className={ROW} disabled={!live || busy} onClick={() => void run1({ do: 'compact', runId: run.runId })}><Shrink size={20} aria-hidden className="text-ink-400" />Compact<span className="ml-auto text-sm text-ink-400">Shorten it at the next step</span></button>
        <button type="button" className={ROW} onClick={newHere}><RotateCcw size={20} aria-hidden className="text-ink-400" />New session here<span className="ml-auto text-sm text-ink-400">{run.project}</span></button>
        <button type="button" className={ROW} onClick={() => { onClose(); onChanges(); }}><Rows3 size={20} aria-hidden className="text-ink-400" />Changes</button>
        <button type="button" className={ROW} onClick={() => setStep('usage')}><Gauge size={20} aria-hidden className="text-ink-400" />Usage</button>
        <button type="button" className={ROW} disabled={!live} onClick={() => setStep('loop')}><Repeat size={20} aria-hidden className="text-ink-400" />Loop<span className="ml-auto text-sm text-ink-400">Repeat a request</span></button>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger">{error}</p>}
    </Dialog>
  );
}

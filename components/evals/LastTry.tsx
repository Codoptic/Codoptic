'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import type { LastTry, TryOutcome } from '@/lib/tic/agents/lastTry';
import { canCorrect, canSaveAsExample } from '@/lib/tic/agents/rowOffers';

const WORDS: Record<TryOutcome, string> = { met: 'Met', 'not met': 'Not met', 'not run': 'Not run', ran: 'Ran once' };

/**
 * The last Try it of this agent: each row with its answer and one press to save it as an example. The expected result is the
 * answer the run gave, so check it before you rely on it. Labels are short; the tooltip says what the press does.
 */
export function LastTryList({ ticId, live, examplesFull }: { ticId: string; live: boolean; examplesFull: boolean }) {
  const [last, setLast] = useState<LastTry | null | undefined>(undefined);
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    fetch(`/api/evals?tic=${encodeURIComponent(ticId)}`)
      .then((response) => (response.ok ? (response.json() as Promise<{ lastTry: LastTry | null }>) : { lastTry: null }))
      .catch(() => ({ lastTry: null }))
      .then((body) => { if (current) setLast(body.lastTry); });
    return () => { current = false; };
  }, [ticId, reload]);

  // C14: a not-met row can have its expected result corrected, in the example it came from.
  const [correcting, setCorrecting] = useState<number | null>(null);
  const [corrected, setCorrected] = useState('');

  const correct = async (input: string) => {
    const response = await fetch('/api/evals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'correct', tic: ticId, input, expected: corrected }) }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as { text?: string; error?: string } | null;
    setMessage(response?.ok ? body?.text ?? 'Corrected.' : body?.error ?? 'Could not correct it.');
    if (response?.ok) { setCorrecting(null); setReload((count) => count + 1); }
  };

  const save = async (index: number) => {
    const response = await fetch('/api/evals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'saveExample', tic: ticId, index }) }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as { text?: string; error?: string } | null;
    setMessage(response?.ok ? body?.text ?? 'Saved as an example.' : body?.error ?? 'Could not save it.');
    if (response?.ok) setReload((count) => count + 1);
  };

  if (last === undefined) return null;
  if (!last) return <p className="text-[14px] leading-6 text-ink-300">No try yet. Try it to see each answer here.</p>;
  return (
    <section aria-labelledby="last-try" className="space-y-3">
      <h3 id="last-try" className="text-[15px] font-semibold text-ink-100">Last try</h3>
      <ul className="space-y-2">
        {last.examples.map((row, index) => (
          <li key={`${row.input}-${index}`} className="rounded-xl border border-ink-600 p-3">
            <p className="text-[14px] leading-6 text-ink-200"><span className="font-medium">{WORDS[row.outcome]}</span>: {row.input}</p>
            <p className="break-words text-[13px] leading-5 text-ink-300">{row.output.trim() || 'No answer.'}</p>
            {canSaveAsExample(row.outcome) && (
              <div className="mt-2">
                <Button filled className="min-h-11" disabled={!live || examplesFull} title="Adds this one-off run as an example. Its expected result is the answer shown, so check it." onClick={() => void save(index)}>Save as example</Button>
              </div>
            )}
            {canCorrect(row.outcome) && (correcting === index ? (
              <div className="mt-2 space-y-2">
                <label className="block text-[14px] text-ink-200">
                  What should it say?
                  <textarea className="mt-1 w-full rounded-xl border border-ink-600 p-2 text-[14px]" rows={3} value={corrected} onChange={(event) => setCorrected(event.target.value)} />
                </label>
                <div className="flex gap-2">
                  <Button filled className="min-h-11" disabled={!live || !corrected.trim()} onClick={() => void correct(row.input)}>Save the expected result</Button>
                  <Button className="min-h-11" onClick={() => setCorrecting(null)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="mt-2">
                <Button className="min-h-11" disabled={!live} onClick={() => { setCorrected(row.expected); setCorrecting(index); }}>Correct the expected result</Button>
              </div>
            ))}
          </li>
        ))}
      </ul>
      {message && <p role="status" className="text-[14px] text-ink-200">{message}</p>}
    </section>
  );
}

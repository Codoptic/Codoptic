'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import type { Verdict } from '@/lib/evals/verdict';

interface CompareResult {
  verdict: Verdict;
  runsFinished: number;
  runsPlanned: number;
  stopped: boolean;
  stoppedEarly?: string;
}

interface Unsaved {
  tracked: string[];
  untracked: string[];
}

const STATUS: Record<string, string> = { better: 'Better', worse: 'Worse', same: 'Same', 'not enough runs': 'Not enough runs' };

/**
 * Compares the text in the box against the saved version on the item's examples. Runs happen in throwaway copies of the project;
 * Stop keeps what has finished. Labels are short; the result says when a difference is not proven.
 */
export function CodeSpaceCompare({
  projectRoot,
  item,
  copy,
  baseline,
  model,
}: {
  projectRoot: string;
  item: string;
  copy: 'project' | 'empty';
  baseline: { label: string; text: string };
  model: { providerId: string; model: string; apiKey?: string; endpoint?: string };
}) {
  const [candidate, setCandidate] = useState(baseline.text);
  const [runs, setRuns] = useState(5);
  const [compareId, setCompareId] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CompareResult | null>(null);
  const [message, setMessage] = useState('');
  // B8: the copies are the last commit. Unsaved work is named here, and the person may include its tracked part.
  const [unsaved, setUnsaved] = useState<Unsaved | null>(null);
  const [withUnsaved, setWithUnsaved] = useState(false);

  useEffect(() => {
    let current = true;
    void fetch('/api/evals/code-space', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'unsaved', projectRoot }) })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: Unsaved | null) => { if (current && body) setUnsaved(body); })
      .catch(() => undefined);
    return () => { current = false; };
  }, [projectRoot]);

  const unsavedCount = (unsaved?.tracked.length ?? 0) + (unsaved?.untracked.length ?? 0);

  const compare = async () => {
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    setCompareId(id);
    setBusy(true);
    setResult(null);
    setMessage('');
    const response = await fetch('/api/evals/code-space', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ do: 'compare', compareId: id, projectRoot, item, copy, baseline: { label: baseline.label, text: baseline.text }, candidate: { label: 'Changed', text: candidate }, runs, model, withUnsaved: withUnsaved && (unsaved?.tracked.length ?? 0) > 0 }),
    }).catch(() => null);
    const body = (await response?.json().catch(() => null)) as (CompareResult & { error?: string }) | null;
    if (response?.ok && body) setResult(body);
    else setMessage(body?.error ?? 'Could not compare.');
    setBusy(false);
    setCompareId('');
  };

  const stop = () => {
    if (compareId) void fetch('/api/evals/code-space', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ do: 'stop', compareId }) });
  };

  return (
    <section aria-labelledby="code-space-compare" className="space-y-3">
      <h3 id="code-space-compare" className="text-[15px] font-semibold text-ink-100">Compare</h3>
      <label className="block text-[14px] text-ink-200">
        Changed version
        <textarea className="mt-1 w-full rounded-xl border border-ink-600 p-2 text-[14px]" rows={6} value={candidate} onChange={(event) => setCandidate(event.target.value)} />
      </label>
      <label className="block text-[14px] text-ink-200">
        Runs for each version
        <select className="ml-2 rounded-lg border border-ink-600 p-1" value={runs} onChange={(event) => setRuns(Number(event.target.value))}>
          {Array.from({ length: 10 }, (_, index) => index + 1).map((count) => <option key={count} value={count}>{count}</option>)}
        </select>
      </label>
      {unsavedCount > 0 && (
        <div className="space-y-1 rounded-xl border border-ink-600 p-2 text-[14px] text-ink-200">
          <p>{unsavedCount === 1 ? '1 changed file' : `${unsavedCount} changed files`} not saved yet. The runs use the last saved commit, so they do not have {unsavedCount === 1 ? 'it' : 'them'}.</p>
          {(unsaved?.tracked.length ?? 0) > 0 && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={withUnsaved} onChange={(event) => setWithUnsaved(event.target.checked)} />
              Include the {unsaved?.tracked.length} changed {unsaved?.tracked.length === 1 ? 'file' : 'files'} I have not saved
            </label>
          )}
          {(unsaved?.untracked.length ?? 0) > 0 && <p>New files not yet added to git are never included.</p>}
        </div>
      )}
      <div className="flex gap-2">
        <Button filled className="min-h-11" disabled={busy} title="Runs each example on both versions in throwaway copies." onClick={() => void compare()}>Compare</Button>
        {busy && <Button className="min-h-11" title="Keeps the runs that have finished and stops the rest." onClick={stop}>Stop</Button>}
      </div>
      {message && <p role="status" className="text-[14px] text-ink-200">{message}</p>}
      {result && (
        <div role="status" className="space-y-2 text-[14px] leading-6 text-ink-200">
          <p className="font-medium text-ink-100">{result.verdict.headline}</p>
          {result.verdict.notProven && <p>{result.verdict.notProven}</p>}
          {result.stoppedEarly && <p>{result.stoppedEarly}</p>}
          {result.stopped && <p>Stopped: {result.runsFinished} of {result.runsPlanned} runs finished.</p>}
          <ul className="space-y-1">
            {result.verdict.examples.map((row) => (
              <li key={row.id} className="break-words">
                <span className="font-medium">{STATUS[row.status] ?? row.status}</span>: {row.label} ({row.baselinePass} of {row.baselineRuns} before, {row.candidatePass} of {row.candidateRuns} changed)
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

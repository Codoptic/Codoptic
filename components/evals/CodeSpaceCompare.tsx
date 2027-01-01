'use client';

import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui';
import { changedFirst, type Verdict } from '@/lib/evals/verdict';
import { rowWord } from '@/lib/evals/rowWords';
import { FolderTrust } from './FolderTrust';

interface CompareResult {
  verdict: Verdict;
  runsFinished: number;
  runsPlanned: number;
  stopped: boolean;
  stoppedEarly?: string;
}

/** A comparison as the server keeps it: its progress, and its result once it is done. */
interface Job {
  compareId: string;
  item: string;
  state: 'running' | 'done' | 'stopped' | 'failed';
  runsFinished: number;
  runsPlanned: number;
  startedAt: number;
  updatedAt: number;
  result?: CompareResult;
  error?: string;
}

interface Unsaved {
  tracked: string[];
  untracked: string[];
}

const FREE_PROVIDERS = new Set(['freerouter', 'local']);
const POLL_MS = 1_500;

const jobKey = (projectRoot: string, item: string) => `codoptic.compare:${projectRoot}:${item}`;
const speedKey = (providerId: string) => `codoptic.compare.msPerRun:${providerId}`;

const minutesText = (ms: number) => {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  return `about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
};

/**
 * Compares the text in the box against the saved version on the item's examples. A comparison is a job: it goes on after the
 * page is closed, its progress is read again after a reload, and Stop keeps what has finished. Nothing starts for a paid model
 * until the person says yes.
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
  const [job, setJob] = useState<Job | null>(null);
  const [message, setMessage] = useState('');
  // V1-E7 point 2: the refusal names the trust question, which the panel shows with the one press that answers it.
  const [trustNeeded, setTrustNeeded] = useState(false);
  const [caseCount, setCaseCount] = useState<number | null>(null);
  const [confirming, setConfirming] = useState(false);
  // B8: the copies are the last commit. Unsaved work is named here, and the person may include its tracked part.
  const [unsaved, setUnsaved] = useState<Unsaved | null>(null);
  const [withUnsaved, setWithUnsaved] = useState(false);
  // C16: the time one run took last time, read after the page is drawn (the server draws the page without a browser store).
  const [perRun, setPerRun] = useState(0);
  // E1 point 2: the dollars for one run, from the kept runs' tokens at the person's own price. Null: not known yet. The server says
  // whether the app prices the model at all (a plan or a local model does not), which overrides the list below.
  const [priced, setPriced] = useState<{ free: boolean; usdPerRun: number | null } | null>(null);

  useEffect(() => {
    setPerRun(Number(window.localStorage.getItem(speedKey(model.providerId))) || 0);
  }, [model.providerId]);

  const post = (body: Record<string, unknown>) =>
    fetch('/api/evals/code-space', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);

  // B8: unsaved work, and how many examples there are, for the start line.
  useEffect(() => {
    let current = true;
    void post({ do: 'unsaved', projectRoot })
      .then((response) => (response?.ok ? response.json() : null))
      .then((body: Unsaved | null) => { if (current && body) setUnsaved(body); })
      .catch(() => undefined);
    void post({ do: 'list', projectRoot, item })
      .then((response) => (response?.ok ? response.json() : null))
      .then((body: { cases?: unknown[] } | null) => { if (current && body?.cases) setCaseCount(body.cases.length); })
      .catch(() => undefined);
    return () => { current = false; };
  }, [projectRoot, item]);

  // E1 point 2: read again when a comparison ends, since its kept runs are the estimate's basis.
  useEffect(() => {
    let current = true;
    void post({ do: 'estimate', item, model: { providerId: model.providerId, model: model.model } })
      .then((response) => (response?.ok ? response.json() : null))
      .then((body: { free?: boolean; usdPerRun?: number } | null) => {
        if (current && body) setPriced({ free: body.free === true, usdPerRun: typeof body.usdPerRun === 'number' ? body.usdPerRun : null });
      })
      .catch(() => undefined);
    return () => { current = false; };
  }, [item, model.providerId, model.model, job?.state]);

  // C15: a comparison started earlier, here or before a reload, is read again from the server.
  useEffect(() => {
    const saved = window.localStorage.getItem(jobKey(projectRoot, item));
    if (!saved) return;
    let current = true;
    void fetch(`/api/evals/code-space?compareId=${encodeURIComponent(saved)}`)
      .then((response) => (response.ok ? response.json() : null))
      .then((body: Job | null) => {
        if (!current) return;
        if (body) setJob(body);
        else window.localStorage.removeItem(jobKey(projectRoot, item));
      })
      .catch(() => undefined);
    return () => { current = false; };
  }, [projectRoot, item]);

  // C15: while a comparison runs, its progress is read until it ends.
  useEffect(() => {
    if (job?.state !== 'running') return;
    const timer = window.setTimeout(() => {
      fetch(`/api/evals/code-space?compareId=${encodeURIComponent(job.compareId)}`)
        .then((response) => (response.ok ? response.json() : null))
        .then((body: Job | null) => {
          if (!body) return;
          setJob(body);
          if (body.state !== 'running' && body.runsFinished > 0) {
            const elapsed = Math.max(1, body.updatedAt - body.startedAt);
            window.localStorage.setItem(speedKey(model.providerId), String(elapsed / body.runsFinished));
          }
        })
        .catch(() => undefined);
    }, POLL_MS);
    return () => window.clearTimeout(timer);
  }, [job, model.providerId]);

  const planned = caseCount === null ? null : caseCount * 2 * runs;
  const free = priced ? priced.free : FREE_PROVIDERS.has(model.providerId);
  const usdPerRun = priced?.usdPerRun ?? null;
  const estimate = planned !== null && perRun > 0 ? minutesText(planned * perRun) : null;
  const runWord = planned === 1 ? 'run' : 'runs';
  // E1 point 2: "about $0.40 for 30 runs" once a price is known; otherwise "Price not known yet: 30 runs". A free model gets no price line.
  const priceLine = usdPerRun === null || planned === null
    ? `We do not know this model's price.`
    : `That costs ${usdPerRun * planned < 0.01 ? 'under $0.01' : `about $${(usdPerRun * planned).toFixed(2)}`} in all.`;

  const start = async () => {
    setConfirming(false);
    setMessage('');
    setTrustNeeded(false);
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    const response = await post({ do: 'compare', compareId: id, projectRoot, item, copy, baseline: { label: baseline.label, text: baseline.text }, candidate: { label: 'Changed', text: candidate }, runs, model, withUnsaved: withUnsaved && (unsaved?.tracked.length ?? 0) > 0 });
    const body = (await response?.json().catch(() => null)) as { compareId?: string; runsPlanned?: number; error?: string; trustNeeded?: boolean } | null;
    if (response?.status === 202 && body?.compareId) {
      window.localStorage.setItem(jobKey(projectRoot, item), body.compareId);
      setJob({ compareId: body.compareId, item, state: 'running', runsFinished: 0, runsPlanned: body.runsPlanned ?? 0, startedAt: Date.now(), updatedAt: Date.now() });
    } else {
      setMessage(body?.error ?? 'Could not compare.');
      if (body?.trustNeeded) setTrustNeeded(true);
    }
  };

  // C16: a paid model waits for a yes; a free or local model starts at one press.
  const compare = () => {
    if (busy) return;
    if (free) void start();
    else setConfirming(true);
  };

  const stop = () => {
    if (job?.compareId) void post({ do: 'stop', compareId: job.compareId });
  };

  const busy = job?.state === 'running';
  // When Stop (or the end of a run) removes the Stop button, keyboard focus would fall to the page. Put it back on Compare.
  const compareRef = useRef<HTMLButtonElement>(null);
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && document.activeElement === document.body) compareRef.current?.focus();
    wasBusy.current = busy;
  }, [busy]);
  const unsavedCount = (unsaved?.tracked.length ?? 0) + (unsaved?.untracked.length ?? 0);

  return (
    <section aria-labelledby="code-space-compare" className="space-y-3">
      <h3 id="code-space-compare" className="text-[15px] font-semibold text-ink-100">Compare</h3>
      {/* V1-E5 point 3: the engine runs both versions on one model, so that is said, not implied. */}
      <p className="text-[14px] text-ink-200">Both versions run on the model you chose here: {model.model}. Comparing two models is not available yet.</p>
      <label className="block text-[14px] text-ink-200">
        Changed version
        <textarea className="mt-1 w-full rounded-xl border border-ink-600 bg-ink-950 p-2 text-[14px] text-ink-100 placeholder:text-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" rows={6} value={candidate} onChange={(event) => setCandidate(event.target.value)} />
      </label>
      <label className="block text-[14px] text-ink-200">
        Runs for each version
        <select className="ml-2 min-h-11 rounded-lg border border-ink-600 bg-ink-950 px-2 text-[14px] text-ink-100" value={runs} onChange={(event) => setRuns(Number(event.target.value))}>
          {Array.from({ length: 10 }, (_, index) => index + 1).map((count) => <option key={count} value={count}>{count}</option>)}
        </select>
      </label>
      {planned !== null && !busy && (
        <p className="text-[14px] text-ink-200">
          {planned} {runWord} in all: each example runs {runs} {runs === 1 ? 'time' : 'times'} on the saved version and {runs} {runs === 1 ? 'time' : 'times'} on the changed version{estimate ? `. That is ${estimate}, based on your last comparison` : ''}.{' '}
          {!free && `${priceLine} Nothing starts until you say yes.`}
        </p>
      )}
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
      {confirming ? (
        <div role="alertdialog" aria-label="Confirm paid comparison" className="space-y-2 text-[14px] text-ink-200">
          <p>Start {planned ?? 'these'} runs on a paid model?</p>
          <div className="flex gap-2">
            <Button filled className="min-h-11" onClick={() => void start()}>Yes, start</Button>
            <Button className="min-h-11" onClick={() => setConfirming(false)}>Not now</Button>
          </div>
        </div>
      ) : (
        <div className="flex gap-2">
          {/* Not `disabled` while a run goes: a disabled button drops keyboard focus to the page. Pressing it again does nothing. */}
          <Button ref={compareRef} filled className="min-h-11 aria-disabled:cursor-not-allowed aria-disabled:opacity-50" aria-disabled={busy || undefined} title="Runs each example on both versions in throwaway copies." onClick={compare}>Compare</Button>
          {busy && <Button className="min-h-11" title="Keeps the runs that have finished and stops the rest." onClick={stop}>Stop</Button>}
        </div>
      )}
      {busy && job && (
        <p role="status" className="text-[14px] text-ink-200">
          Running: {job.runsFinished} of {job.runsPlanned} runs finished{job.runsFinished > 0 ? `, ${minutesText(((Date.now() - job.startedAt) / job.runsFinished) * (job.runsPlanned - job.runsFinished))} left` : ''}.
        </p>
      )}
      {message && <p role="status" className="text-[14px] text-ink-200">{message}</p>}
      {trustNeeded && <FolderTrust projectRoot={projectRoot} onTrusted={() => { setTrustNeeded(false); setMessage('Trusted. Press Compare to start.'); }} />}
      {job?.state === 'failed' && <p role="status" className="text-[14px] text-ink-200">{job.error ?? 'The comparison failed.'}</p>}
      {/* A run the server stopped (a restart) has no summary; its error says what happened and that the runs that finished are kept. */}
      {job?.state === 'stopped' && !job.result && job.error && <p role="status" className="text-[14px] text-ink-200">{job.error}</p>}
      {job && job.state !== 'running' && job.result && (
        <div role="status" className="space-y-2 text-[14px] leading-6 text-ink-200">
          <p className="font-medium text-ink-100">{job.result.verdict.headline}</p>
          {job.result.verdict.notProven && <p>{job.result.verdict.notProven}</p>}
          {job.result.stoppedEarly && <p>{job.result.stoppedEarly}</p>}
          {job.result.stopped && <p>Stopped: {job.result.runsFinished} of {job.result.runsPlanned} runs finished.</p>}
          <ul className="space-y-1">
            {changedFirst(job.result.verdict.examples).map((row) => (
              <li key={row.id} className="break-words">
                <span className="font-medium">{rowWord(row).replace(/^./, (letter) => letter.toUpperCase())}</span>: {row.label} (saved version {row.baselinePass} of {row.baselineRuns} passed, changed version {row.candidatePass} of {row.candidateRuns} passed)
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

'use client';

import { useEffect, useState } from 'react';

/**
 * The preview before a finished run's helpers are saved as a workflow. Each step is shown in plain words with a name the
 * person can change, and its place can be moved up or down. Save writes the workflow; then /name runs it. Every control is a
 * button or a labelled field, so it works from the keyboard, and the result is announced politely.
 */

interface PreviewStep {
  id: string;
  does: string;
  mode: 'read' | 'write';
  files: string[];
}

/** A file the steps name, taken as an input: its plain name is what /command asks for, and its example is what it stands for. */
interface PreviewInput {
  name: string;
  example: string;
}

const BUTTON = 'inline-flex min-h-11 items-center rounded-lg border border-ink-600 px-3 text-[13px] font-medium text-ink-100 hover:bg-ink-800 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
const SMALL = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-2 text-[14px] text-ink-300 hover:text-ink-100 disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';
const FIELD = 'min-h-11 w-full min-w-0 rounded-md border border-ink-600 bg-ink-950 px-2 font-mono text-[13px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

export function SaveWorkflowPreview({ projectRoot, runId, onDone }: { projectRoot: string; runId: string; onDone?: (name: string) => void }) {
  const [steps, setSteps] = useState<PreviewStep[] | null>(null);
  const [inputs, setInputs] = useState<PreviewInput[]>([]);
  const [name, setName] = useState('');
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/code-space/workflow-save?projectRoot=${encodeURIComponent(projectRoot)}&runId=${encodeURIComponent(runId)}`)
      .then((response) => response.json() as Promise<{ ok: boolean; reason?: string; suggestedName?: string; steps?: PreviewStep[]; inputs?: PreviewInput[] }>)
      .then((body) => {
        if (cancelled) return;
        if (body.ok && body.steps) {
          setSteps(body.steps);
          setInputs(body.inputs ?? []);
          setName(body.suggestedName ?? '');
        } else setMessage({ tone: 'error', text: body.reason ?? 'The steps of this run could not be shown.' });
      })
      .catch(() => {
        if (!cancelled) setMessage({ tone: 'error', text: 'The steps of this run could not be shown. Try again.' });
      });
    return () => {
      cancelled = true;
    };
  }, [projectRoot, runId]);

  if (!steps) return <p role="status" className="text-[13px] text-ink-300">{message?.text ?? 'Reading the steps of this run…'}</p>;

  const move = (index: number, by: number) => {
    const target = index + by;
    if (target < 0 || target >= steps.length) return;
    const next = [...steps];
    [next[index], next[target]] = [next[target]!, next[index]!];
    setSteps(next);
  };
  const rename = (index: number, id: string) => setSteps(steps.map((step, at) => (at === index ? { ...step, id } : step)));
  const changeInput = (index: number, change: Partial<PreviewInput>) => setInputs(inputs.map((item, at) => (at === index ? { ...item, ...change } : item)));

  const save = async () => {
    setSaving(true);
    setMessage(null);
    const response = await fetch('/api/code-space/workflow-save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectRoot, runId, name, description: '', steps, inputs }),
    }).catch(() => null);
    setSaving(false);
    const body = (await response?.json().catch(() => null)) as { ok?: boolean; reason?: string; message?: string } | null;
    if (body?.ok) {
      setMessage({ tone: 'ok', text: body.message ?? `Saved /${name}.` });
      onDone?.(name);
    } else setMessage({ tone: 'error', text: body?.reason ?? 'Not saved. Check the names and try again.' });
  };

  return (
    <section aria-label="Save as a workflow" className="rounded-lg border border-ink-700 bg-ink-900 px-3 py-3 text-[13px] leading-5 text-ink-100">
      <label className="block text-ink-300" htmlFor={`wf-name-${runId}`}>Name for /command</label>
      <input id={`wf-name-${runId}`} value={name} onChange={(event) => setName(event.target.value)} className={`${FIELD} mt-1`} spellCheck={false} />
      {inputs.length > 0 && (
        <div className="mt-3">
          <p className="text-ink-300">Inputs: each runs with the file given after its name, for example {inputs[0]!.name}=other/file.ts</p>
          <ul className="mt-1 space-y-2">
            {inputs.map((item, index) => (
              <li key={index} className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2">
                <input aria-label={`Input name for ${item.example}`} value={item.name} onChange={(event) => changeInput(index, { name: event.target.value })} className={FIELD} spellCheck={false} />
                <input aria-label={`Example file for ${item.name}`} value={item.example} onChange={(event) => changeInput(index, { example: event.target.value })} className={FIELD} spellCheck={false} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="mt-3 text-ink-300">Steps, in the order they run:</p>
      <ol className="mt-1 space-y-2">
        {steps.map((step, index) => (
          <li key={index} className="flex min-w-0 flex-col gap-1 rounded-md border border-ink-800 px-2 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <span className="w-6 shrink-0 text-center text-ink-400">{index + 1}</span>
              <label className="sr-only" htmlFor={`wf-step-${runId}-${index}`}>Step name</label>
              <input id={`wf-step-${runId}-${index}`} value={step.id} onChange={(event) => rename(index, event.target.value)} className={FIELD} spellCheck={false} />
              <button type="button" className={SMALL} aria-label={`Move step ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
              <button type="button" className={SMALL} aria-label={`Move step ${index + 1} down`} disabled={index === steps.length - 1} onClick={() => move(index, 1)}>↓</button>
            </div>
            <p className="pl-8 text-ink-300">{step.mode === 'read' ? 'Reads only' : 'Changes files'}{step.files.length ? `: ${step.files.join(', ')}` : ''}</p>
            <p className="pl-8 text-ink-200">{step.does}</p>
          </li>
        ))}
      </ol>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="button" className={BUTTON} disabled={saving || !name.trim()} onClick={save}>Save</button>
        <span role="status" aria-live="polite" className={message?.tone === 'error' ? 'text-danger' : 'text-success'}>{message?.text ?? ''}</span>
      </div>
    </section>
  );
}

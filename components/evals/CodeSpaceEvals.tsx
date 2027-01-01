'use client';

import { useEffect, useId, useState } from 'react';
import { Button } from '@/components/ui';
import { CodeSpaceCompare } from './CodeSpaceCompare';
import { CodeSpaceSaveButton } from './CodeSpaceSave';

/** A saved example as the panel shows it. Checks are kept as the server stores them. */
interface ExampleView {
  id: string;
  input: string;
  expected: string;
  checks: Array<{ kind: 'contains' | 'pattern' | 'fileExists' | 'toolUsed'; text?: string; pattern?: string; path?: string; tool?: string }>;
}

type CheckKind = ExampleView['checks'][number]['kind'];

/** The check words a person reads. "No check" means a model judges the answer. */
const CHECK_LABEL: Record<CheckKind, string> = {
  contains: 'Text it contains',
  pattern: 'Pattern it matches',
  fileExists: 'File it creates',
  toolUsed: 'Tool it uses',
};
const CHECK_HELP: Record<CheckKind, string> = {
  contains: 'The answer must include this text.',
  pattern: 'The answer must match this pattern (a regular expression).',
  fileExists: 'The run must create this file, in its own copy of the project.',
  toolUsed: 'The run must use this tool at least once.',
};
const NO_CHECK = 'none';
const CHECK_KINDS = Object.keys(CHECK_LABEL) as CheckKind[];

const checkValue = (check: ExampleView['checks'][number]) => check.text ?? check.pattern ?? check.path ?? check.tool ?? '';

/** A check as the server stores it, from the kind and the value typed in the panel. */
const checkFrom = (kind: CheckKind, value: string) =>
  kind === 'contains' ? { kind, text: value } : kind === 'pattern' ? { kind, pattern: value } : kind === 'fileExists' ? { kind, path: value } : { kind, tool: value };

const EMPTY_DRAFT = { input: '', expected: '', kind: NO_CHECK as CheckKind | typeof NO_CHECK, value: '' };

/**
 * The examples of one Code Space agent or skill, and the comparison of its text. An example can be added by hand, or saved from the
 * last finished run here. Examples are corrected in place (what it should do, its input and its check), or deleted after a second
 * press. The comparison starts from the item's own saved file.
 */
export function CodeSpaceEvals({ projectRoot, item, copy, model, lastRunId, lastRunRequest }: { projectRoot: string; item: string; copy: 'project' | 'empty'; model: { providerId: string; model: string; apiKey?: string; endpoint?: string }; lastRunId?: string; lastRunRequest?: string }) {
  const formId = useId();
  const [examples, setExamples] = useState<ExampleView[] | null>(null);
  const [problem, setProblem] = useState('');
  const [text, setText] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [adding, setAdding] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  const post = (body: Record<string, unknown>) =>
    fetch('/api/evals/code-space', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectRoot, item, ...body }) })
      .then(async (response) => ({ ok: response.ok, body: (await response.json().catch(() => ({}))) as Record<string, unknown> }))
      .catch(() => ({ ok: false, body: {} as Record<string, unknown> }));

  const load = async () => {
    const listed = await post({ do: 'list' });
    if (listed.ok) {
      setExamples((listed.body.cases as ExampleView[]) ?? []);
      setProblem('');
    } else {
      setExamples([]);
      setProblem(String(listed.body.error ?? 'The examples could not be read.'));
    }
    const read = await post({ do: 'text' });
    setText(read.ok ? String(read.body.text ?? '') : null);
  };

  useEffect(() => {
    void load();
    // load reads the panel's item; it is run again only when the item changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectRoot, item]);

  const startEdit = (example: ExampleView) => {
    setMessage('');
    setConfirmDelete(null);
    setAdding(false);
    setEditing(example.id);
    const first = example.checks[0];
    setDraft({ input: example.input, expected: example.expected, kind: first?.kind ?? NO_CHECK, value: first ? checkValue(first) : '' });
  };

  const startAdd = () => {
    setMessage('');
    setEditing(null);
    setConfirmDelete(null);
    setDraft(EMPTY_DRAFT);
    setAdding(true);
  };

  const checksOf = () => (draft.kind !== NO_CHECK && draft.value.trim() ? [checkFrom(draft.kind, draft.value.trim())] : []);

  const save = async (id: string) => {
    const result = await post({ do: 'edit', id, input: draft.input, expected: draft.expected, checks: checksOf() });
    if (result.ok) {
      setEditing(null);
      setMessage('Saved. The example is changed for its next comparison.');
      await load();
    } else {
      setMessage(String(result.body.error ?? 'Could not save the example.'));
    }
  };

  const add = async () => {
    const result = await post({ do: 'add', input: draft.input, expected: draft.expected, checks: checksOf() });
    if (result.ok) {
      setAdding(false);
      setDraft(EMPTY_DRAFT);
      setMessage('Example added.');
      await load();
    } else {
      setMessage(String(result.body.error ?? 'Could not add the example.'));
    }
  };

  const remove = async (id: string) => {
    const result = await post({ do: 'delete', id });
    setConfirmDelete(null);
    setMessage(result.ok && result.body.deleted ? 'Example deleted.' : 'Could not delete the example.');
    await load();
  };

  const exampleForm = (onSave: () => void, onCancel: () => void, saveLabel: string) => (
    <div className="space-y-2">
      <div className="block">
        <label htmlFor={`${formId}-input`}>Input: what you would ask it</label>
        <textarea id={`${formId}-input`} className="mt-1 w-full rounded-xl border border-ink-600 bg-ink-950 p-2 text-[14px] text-ink-100 placeholder:text-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" rows={2} autoFocus value={draft.input} onChange={(event) => setDraft({ ...draft, input: event.target.value })} />
      </div>
      <div className="block">
        <label htmlFor={`${formId}-expected`}>What a good answer does</label>
        <textarea id={`${formId}-expected`} className="mt-1 w-full rounded-xl border border-ink-600 bg-ink-950 p-2 text-[14px] text-ink-100 placeholder:text-ink-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" rows={3} value={draft.expected} onChange={(event) => setDraft({ ...draft, expected: event.target.value })} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor={`${formId}-check`}>Check</label>
        <select id={`${formId}-check`} className="min-h-11 rounded-lg border border-ink-600 bg-ink-950 px-2 text-[14px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as CheckKind | typeof NO_CHECK })}>
          <option value={NO_CHECK}>No check: a model judges it</option>
          {CHECK_KINDS.map((kind) => <option key={kind} value={kind}>{CHECK_LABEL[kind]}</option>)}
        </select>
        {draft.kind !== NO_CHECK && (
          <>
            <label htmlFor={`${formId}-value`} className="min-w-0">{CHECK_LABEL[draft.kind]}</label>
            <input id={`${formId}-value`} className="min-h-11 min-w-0 flex-1 rounded-lg border border-ink-600 bg-ink-950 px-2 text-[14px] text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent" value={draft.value} onChange={(event) => setDraft({ ...draft, value: event.target.value })} />
          </>
        )}
      </div>
      {draft.kind !== NO_CHECK && <p className="text-[13px] text-ink-400">{CHECK_HELP[draft.kind]}</p>}
      <div className="flex gap-2">
        <Button filled className="min-h-11" disabled={!draft.input.trim()} onClick={onSave}>{saveLabel}</Button>
        <Button className="min-h-11" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );

  return (
    <section aria-labelledby="code-space-examples" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="code-space-examples" className="text-[15px] font-semibold text-ink-100">Examples</h3>
        {!adding && !editing && <Button className="min-h-11" title="Type an input and what a good answer does." onClick={startAdd}>Add an example</Button>}
      </div>
      {adding && (
        <div className="rounded-xl border border-ink-600 p-3 text-[14px] text-ink-200">
          {exampleForm(() => void add(), () => setAdding(false), 'Add example')}
        </div>
      )}
      {examples === null && <p className="text-[14px] text-ink-200">Loading examples…</p>}
      {problem && <p role="alert" className="text-[14px] text-danger">{problem}</p>}
      {examples?.length === 0 && !problem && <p className="text-[14px] text-ink-200">No examples yet. Add one, or save the last run as an example.</p>}
      <ul className="space-y-3">
        {examples?.map((example) => (
          <li key={example.id} className="space-y-2 rounded-xl border border-ink-600 p-3 text-[14px] text-ink-200">
            {editing === example.id ? (
              <div className="space-y-2">
                {exampleForm(() => void save(example.id), () => setEditing(null), 'Save example')}
              </div>
            ) : (
              <div className="space-y-1">
                <p className="break-words"><span className="font-medium text-ink-100">What it should do:</span> {example.expected || 'Not written yet'}</p>
                <p className="break-words"><span className="font-medium text-ink-100">Input:</span> {example.input}</p>
                <p>{example.checks.length ? `Checks: ${example.checks.map((check) => `${CHECK_LABEL[check.kind]} "${checkValue(check)}"`).join('; ')}` : 'No check: a model judges the answer.'}</p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <Button className="min-h-11" onClick={() => startEdit(example)} aria-label={`Edit the example: ${example.input}`}>Edit</Button>
                  {confirmDelete === example.id ? (
                    <>
                      <Button className="min-h-11" onClick={() => void remove(example.id)}>Yes, delete it</Button>
                      <Button className="min-h-11" onClick={() => setConfirmDelete(null)}>Keep it</Button>
                    </>
                  ) : (
                    <Button className="min-h-11" onClick={() => setConfirmDelete(example.id)} aria-label={`Delete the example: ${example.input}`}>Delete</Button>
                  )}
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
      {lastRunId && (
        <div className="space-y-1">
          {lastRunRequest && <p className="text-[13px] text-ink-400">Last run: {lastRunRequest.length > 120 ? `${lastRunRequest.slice(0, 120)}…` : lastRunRequest}</p>}
          <CodeSpaceSaveButton projectRoot={projectRoot} item={item} runId={lastRunId} onSaved={() => void load()} />
        </div>
      )}
      {message && <p role="status" className="text-[14px] text-ink-200">{message}</p>}
      {text === null && examples && examples.length > 0 && (
        <p className="text-[14px] text-ink-200">This has no file in the project, so its text cannot be compared. Add it to the project to compare it.</p>
      )}
      {text !== null && examples && examples.length > 0 && (
        <CodeSpaceCompare projectRoot={projectRoot} item={item} copy={copy} baseline={{ label: 'Saved version', text }} model={model} />
      )}
    </section>
  );
}

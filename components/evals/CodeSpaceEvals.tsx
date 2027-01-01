'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';
import { CodeSpaceCompare } from './CodeSpaceCompare';

/** A saved example as the panel shows it. Checks are kept as the server stores them. */
interface ExampleView {
  id: string;
  input: string;
  expected: string;
  checks: Array<{ kind: 'contains' | 'pattern' | 'fileExists' | 'toolUsed'; text?: string; pattern?: string; path?: string; tool?: string }>;
}

const CHECK_LABEL: Record<ExampleView['checks'][number]['kind'], string> = {
  contains: 'Text it contains',
  pattern: 'Pattern it matches',
  fileExists: 'File it creates',
  toolUsed: 'Tool it uses',
};

const checkValue = (check: ExampleView['checks'][number]) => check.text ?? check.pattern ?? check.path ?? check.tool ?? '';

/**
 * The examples of one Code Space agent or skill, and the comparison of its text. Examples can be corrected in place: what it should
 * do, its input and its checks; or deleted (asked twice). The comparison starts from the item's own saved file.
 */
export function CodeSpaceEvals({ projectRoot, item, copy, model }: { projectRoot: string; item: string; copy: 'project' | 'empty'; model: { providerId: string; model: string; apiKey?: string; endpoint?: string } }) {
  const [examples, setExamples] = useState<ExampleView[] | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState({ input: '', expected: '', kind: 'contains' as ExampleView['checks'][number]['kind'], value: '' });
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  const post = (body: Record<string, unknown>) =>
    fetch('/api/evals/code-space', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ projectRoot, item, ...body }) })
      .then(async (response) => ({ ok: response.ok, body: (await response.json().catch(() => ({}))) as Record<string, unknown> }))
      .catch(() => ({ ok: false, body: {} as Record<string, unknown> }));

  const load = async () => {
    const listed = await post({ do: 'list' });
    if (listed.ok) setExamples((listed.body.cases as ExampleView[]) ?? []);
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
    setEditing(example.id);
    const first = example.checks[0];
    setDraft({ input: example.input, expected: example.expected, kind: first?.kind ?? 'contains', value: first ? checkValue(first) : '' });
  };

  const save = async (id: string) => {
    const checks = draft.value.trim() ? [{ kind: draft.kind, ...(draft.kind === 'contains' ? { text: draft.value } : draft.kind === 'pattern' ? { pattern: draft.value } : draft.kind === 'fileExists' ? { path: draft.value } : { tool: draft.value }) }] : [];
    const result = await post({ do: 'edit', id, input: draft.input, expected: draft.expected, checks });
    if (result.ok) {
      setEditing(null);
      setMessage('Saved. The example is changed for its next comparison.');
      await load();
    } else {
      setMessage(String(result.body.error ?? 'Could not save the example.'));
    }
  };

  const remove = async (id: string) => {
    const result = await post({ do: 'delete', id });
    setConfirmDelete(null);
    setMessage(result.ok && result.body.deleted ? 'Example deleted.' : 'Could not delete the example.');
    await load();
  };

  return (
    <section aria-labelledby="code-space-examples" className="space-y-3">
      <h3 id="code-space-examples" className="text-[15px] font-semibold text-ink-100">Examples</h3>
      {examples === null && <p className="text-[14px] text-ink-200">Loading examples…</p>}
      {examples?.length === 0 && <p className="text-[14px] text-ink-200">No examples yet. Save a run as an example to start.</p>}
      <ul className="space-y-3">
        {examples?.map((example) => (
          <li key={example.id} className="space-y-2 rounded-xl border border-ink-600 p-3 text-[14px] text-ink-200">
            {editing === example.id ? (
              <div className="space-y-2">
                <label className="block">
                  What should it do?
                  <textarea className="mt-1 w-full rounded-xl border border-ink-600 p-2" rows={3} autoFocus value={draft.expected} onChange={(event) => setDraft({ ...draft, expected: event.target.value })} />
                </label>
                <label className="block">
                  Input
                  <textarea className="mt-1 w-full rounded-xl border border-ink-600 p-2" rows={2} value={draft.input} onChange={(event) => setDraft({ ...draft, input: event.target.value })} />
                </label>
                <div className="flex flex-wrap gap-2">
                  <label>
                    Check
                    <select className="ml-2 rounded-lg border border-ink-600 p-1" value={draft.kind} onChange={(event) => setDraft({ ...draft, kind: event.target.value as ExampleView['checks'][number]['kind'] })}>
                      {(Object.keys(CHECK_LABEL) as Array<keyof typeof CHECK_LABEL>).map((kind) => <option key={kind} value={kind}>{CHECK_LABEL[kind]}</option>)}
                    </select>
                  </label>
                  <label className="flex-1">
                    Value
                    <input className="ml-2 w-2/3 rounded-lg border border-ink-600 p-1" value={draft.value} onChange={(event) => setDraft({ ...draft, value: event.target.value })} />
                  </label>
                </div>
                <div className="flex gap-2">
                  <Button filled className="min-h-11" onClick={() => void save(example.id)}>Save example</Button>
                  <Button className="min-h-11" onClick={() => setEditing(null)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div className="space-y-1">
                <p className="break-words"><span className="font-medium text-ink-100">What it should do:</span> {example.expected || 'Not written yet'}</p>
                <p className="break-words"><span className="font-medium text-ink-100">Input:</span> {example.input}</p>
                <p>{example.checks.length ? `Checks: ${example.checks.map((check) => `${CHECK_LABEL[check.kind]} "${checkValue(check)}"`).join('; ')}` : 'No code check: a model judges it.'}</p>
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
      {message && <p role="status" className="text-[14px] text-ink-200">{message}</p>}
      {text !== null && examples && examples.length > 0 && (
        <CodeSpaceCompare projectRoot={projectRoot} item={item} copy={copy} baseline={{ label: 'Now', text }} model={model} />
      )}
    </section>
  );
}

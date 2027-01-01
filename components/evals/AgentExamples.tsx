'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/ui';

interface Example { input: string; expected: string }

/**
 * The examples on an agent's card: each is an input and the result it should give. Add, edit and delete are one press each,
 * and change nothing else. Labels are short; the tooltip says what the press does.
 */
export function AgentExamples({ ticId, live, max }: { ticId: string; live: boolean; max: number }) {
  const [examples, setExamples] = useState<Example[] | null>(null);
  const [message, setMessage] = useState('');
  const [reload, setReload] = useState(0);
  // Which row is being edited (its place), or -1 for a new one; the form holds what is typed.
  const [editing, setEditing] = useState<number | null>(null);
  const [input, setInput] = useState('');
  const [expected, setExpected] = useState('');

  useEffect(() => {
    let current = true;
    fetch(`/api/evals?tic=${encodeURIComponent(ticId)}`)
      .then((response) => (response.ok ? (response.json() as Promise<{ examples?: Example[] }>) : { examples: [] }))
      .catch(() => ({ examples: [] as Example[] }))
      .then((body) => { if (current) setExamples(body.examples ?? []); });
    return () => { current = false; };
  }, [ticId, reload]);

  const send = async (body: Record<string, unknown>, done: string) => {
    const response = await fetch('/api/evals', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tic: ticId, ...body }) }).catch(() => null);
    const reply = (await response?.json().catch(() => null)) as { text?: string; error?: string } | null;
    setMessage(response?.ok ? reply?.text ?? done : reply?.error ?? 'That did not save.');
    if (response?.ok) {
      setEditing(null);
      setReload((count) => count + 1);
    }
    return Boolean(response?.ok);
  };

  const startEdit = (at: number) => {
    const row = examples?.[at];
    setEditing(at);
    setInput(row?.input ?? '');
    setExpected(row?.expected ?? '');
  };

  const startAdd = () => {
    setEditing(-1);
    setInput('');
    setExpected('');
  };

  const save = () => {
    if (editing === null) return;
    if (editing === -1) void send({ do: 'addExample', input, expected }, 'Example added.');
    else void send({ do: 'editExample', index: editing, input, expected }, 'Example saved.');
  };

  const count = examples?.length ?? 0;
  return (
    <section aria-labelledby="agent-examples" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="agent-examples" className="text-[15px] font-semibold text-ink-100">Examples</h3>
        <span className="text-[13px] text-ink-300">{count} of {max}</span>
      </div>
      {examples === null ? null : examples.length === 0 ? (
        <p className="text-[14px] leading-6 text-ink-300">No examples yet. Add one, or save a run from Last try.</p>
      ) : (
        <ul className="space-y-2">
          {examples.map((row, index) => (
            <li key={`${row.input}-${index}`} className="rounded-xl border border-ink-600 p-3">
              {editing === index ? null : (
                <>
                  <p className="break-words text-[14px] leading-6 text-ink-200"><span className="font-medium">In:</span> {row.input}</p>
                  <p className="break-words text-[14px] leading-6 text-ink-300"><span className="font-medium">Should give:</span> {row.expected}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button className="min-h-11" disabled={!live || editing !== null} title="Change this example" onClick={() => startEdit(index)}>Edit</Button>
                    <Button className="min-h-11" disabled={!live || editing !== null} title="Remove this example from the agent" onClick={() => void send({ do: 'deleteExample', index }, 'Example deleted.')}>Delete</Button>
                  </div>
                </>
              )}
              {editing === index && <ExampleForm input={input} expected={expected} setInput={setInput} setExpected={setExpected} onSave={save} onCancel={() => setEditing(null)} />}
            </li>
          ))}
        </ul>
      )}
      {editing === -1 ? (
        <ExampleForm input={input} expected={expected} setInput={setInput} setExpected={setExpected} onSave={save} onCancel={() => setEditing(null)} />
      ) : (
        <Button filled className="min-h-11" disabled={!live || editing !== null || count >= max} title={count >= max ? `An agent keeps up to ${max}. Delete one first.` : 'Add an input and what it should give'} onClick={startAdd}>Add example</Button>
      )}
      {message && <p role="status" className="text-[14px] text-ink-200">{message}</p>}
    </section>
  );
}

function ExampleForm({ input, expected, setInput, setExpected, onSave, onCancel }: { input: string; expected: string; setInput: (value: string) => void; setExpected: (value: string) => void; onSave: () => void; onCancel: () => void }) {
  return (
    <div className="mt-2 space-y-2">
      <label className="block text-[14px] text-ink-200">
        Input
        <textarea className="mt-1 w-full rounded-xl border border-ink-600 p-2 text-[14px]" rows={2} value={input} onChange={(event) => setInput(event.target.value)} />
      </label>
      <label className="block text-[14px] text-ink-200">
        Should give
        <textarea className="mt-1 w-full rounded-xl border border-ink-600 p-2 text-[14px]" rows={3} value={expected} onChange={(event) => setExpected(event.target.value)} />
      </label>
      <div className="flex flex-wrap gap-2">
        <Button filled className="min-h-11" disabled={!input.trim() || !expected.trim()} onClick={onSave}>Save example</Button>
        <Button className="min-h-11" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}

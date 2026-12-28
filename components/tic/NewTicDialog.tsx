'use client';

import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui';
import { Dialog } from '@/components/ui/Dialog';
import { Field, field } from '@/components/ui/Field';
import type { TicColour } from '@/lib/tic/types';
import { ColourPick } from './ColourPick';
import type { Act } from './shared';

/** Makes another Tic with its own name, look and manner. Its records stay apart from the others. */
export function NewTicDialog({ act, onClose, onMade }: { act: Act; onClose: () => void; onMade: (id: string) => void }) {
  const [name, setName] = useState('');
  const [colour, setColour] = useState<TicColour>('violet');
  const [about, setAbout] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim()) { setProblem('Give it a name.'); return; }
    setBusy(true);
    setProblem(null);
    const reply = await act({ do: 'saveTic', name: name.trim(), colour, about: about.trim() });
    setBusy(false);
    if (reply.ok && reply.tic) onMade(reply.tic);
    else if (reply.ok) onClose();
    else setProblem(reply.error);
  };

  return (
    <Dialog
      title="New Tic"
      description="A second Tic keeps its own conversation, tasks and memory."
      onClose={onClose}
      width={480}
      actions={<>
        <Button className="min-h-11" onClick={onClose} disabled={busy}>Cancel</Button>
        <Button type="submit" form="new-tic-form" tone="go" filled className="min-h-11" busy={busy}>Make Tic</Button>
      </>}
    >
      <form id="new-tic-form" onSubmit={(event) => void submit(event)} className="space-y-4">
        <Field label="Name">
          <input value={name} maxLength={40} required autoFocus onChange={(event) => setName(event.target.value)} placeholder="Work" className={`${field} min-h-11`} />
        </Field>
        <ColourPick value={colour} onChange={setColour} />
        <Field label="How should it behave?">
          <textarea value={about} maxLength={4000} rows={3} onChange={(event) => setAbout(event.target.value)} placeholder="Keep it to work: meetings, clients and deadlines." className={`${field} py-2`} />
        </Field>
        {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
      </form>
    </Dialog>
  );
}

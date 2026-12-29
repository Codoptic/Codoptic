'use client';

import { useId, useState } from 'react';
import { Button, Dialog } from '@/components/ui';
import { field } from '@/components/ui/Field';
import { SKILL_NAME_MAX, SKILL_STEPS_MAX, SKILL_WHEN_MAX, type SkillWordsShape } from '@/lib/tic/skillFacts';

export interface SkillFormProps {
  title: string;
  description: string;
  initial: SkillWordsShape;
  /** Drafted from words someone else wrote. */
  outside: boolean;
  /** Drafted from private data: read only on this Mac. */
  private: boolean;
  /** Said above the words, such as why the steps were kept as recorded. */
  note?: string;
  /** A recorded how-to: the person chooses at Keep whether it holds private details, and that choice is sent with the words. */
  choosePrivate?: boolean;
  /** Keep or Save. Resolves to an error to show, or null once it is saved. */
  onSave: (words: SkillWordsShape & { private?: boolean }) => Promise<string | null>;
  onClose: () => void;
  saveLabel?: string;
}

/** The words of one how-to, for Keep (a new one) and for Edit. Nothing is saved until the person taps the save button. */
export function SkillForm({ title, description, initial, outside, private: onlyHere, note, choosePrivate = false, onSave, onClose, saveLabel = 'Keep' }: SkillFormProps) {
  const ids = useId();
  const [words, setWords] = useState<SkillWordsShape>(initial);
  const [holds, setHolds] = useState(onlyHere);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = words.name.trim() !== '' && words.steps.trim() !== '';

  const save = async () => {
    setBusy(true);
    const error = await onSave({ name: words.name.trim(), when: words.when.trim(), steps: words.steps.trim(), ...(choosePrivate ? { private: holds } : {}) });
    setBusy(false);
    if (error) setProblem(error);
  };

  return (
    <Dialog title={title} description={description} onClose={onClose} width={560}>
      <div className="space-y-4">
        {outside && <p className="rounded-xl border border-warn/50 bg-warn/10 px-3 py-2 text-[14px] leading-5 text-ink-100">Made from words someone else wrote. Tic reads it as information, and still asks before it acts.</p>}
        {onlyHere && !choosePrivate && <p className="text-[14px] leading-5 text-ink-300">Kept on this Mac. Only the model on this Mac reads it.</p>}
        {choosePrivate && (
          <div className="space-y-1">
            <label className="flex min-h-11 items-center gap-2 text-[15px] text-ink-100">
              <input type="checkbox" checked={holds} onChange={(event) => setHolds(event.target.checked)} className="h-4 w-4" />
              Holds private details
            </label>
            <p className="text-[14px] leading-5 text-ink-300">{holds ? 'On: only the model on this Mac reads this how-to.' : 'Off: any model you have set up reads it.'}</p>
          </div>
        )}
        {note && <p className="rounded-xl border border-ink-600 px-3 py-2 text-[14px] leading-5 text-ink-200">{note}</p>}
        <div>
          <label htmlFor={`${ids}-name`} className="mb-1 block text-[15px] text-ink-200">Name</label>
          <input id={`${ids}-name`} value={words.name} maxLength={SKILL_NAME_MAX} onChange={(event) => setWords({ ...words, name: event.target.value })} className={`${field} block min-h-11 w-full`} />
        </div>
        <div>
          <label htmlFor={`${ids}-when`} className="mb-1 block text-[15px] text-ink-200">When to use it</label>
          <input id={`${ids}-when`} value={words.when} maxLength={SKILL_WHEN_MAX} onChange={(event) => setWords({ ...words, when: event.target.value })} className={`${field} block min-h-11 w-full`} />
        </div>
        <div>
          <label htmlFor={`${ids}-steps`} className="mb-1 block text-[15px] text-ink-200">Steps</label>
          <textarea id={`${ids}-steps`} value={words.steps} maxLength={SKILL_STEPS_MAX} rows={7} onChange={(event) => setWords({ ...words, steps: event.target.value })} className={`${field} block w-full resize-y py-2`} />
        </div>
        {problem && <p role="alert" className="text-[13px] text-danger">{problem}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button className="min-h-11" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button tone="good" filled className="min-h-11" busy={busy} disabled={!ready || busy} onClick={() => void save()}>{saveLabel}</Button>
        </div>
      </div>
    </Dialog>
  );
}

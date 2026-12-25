'use client';

import { useEffect, useId, useMemo, useRef, type FormEvent } from 'react';
import { Button, Dialog, Field, field } from '@/components/ui';

interface Props {
  open: boolean;
  currentName: string;
  onChange: (value: string) => void;
  onSave: () => void;
  onCancel: () => void;
}

/** Renaming a session: one field, the name is checked before Save is allowed. */
export function SessionRenameDialog({ open, currentName, onChange, onSave, onCancel }: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const formId = useId();
  const isValid = useMemo(() => currentName.trim().length > 0, [currentName]);

  useEffect(() => {
    if (!open) return;
    const id = window.requestAnimationFrame(() => inputRef.current?.select());
    return () => window.cancelAnimationFrame(id);
  }, [open]);

  if (!open) return null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (isValid) onSave();
  };

  return (
    <Dialog
      title="Rename session"
      onClose={onCancel}
      width={480}
      actions={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button type="submit" form={formId} tone="go" filled disabled={!isValid}>Save changes</Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-2">
        <Field label="Session name">
          <input
            ref={inputRef}
            id="code-space-session-rename"
            value={currentName}
            onChange={(event) => onChange(event.target.value)}
            placeholder="Enter a session name"
            aria-invalid={!isValid}
            className={`${field} min-h-10 ${isValid ? '' : 'border-danger/70'}`}
          />
        </Field>
        <p className={`min-h-5 text-[13px] leading-5 ${isValid ? 'text-ink-400' : 'text-danger'}`}>
          {isValid ? 'Use a short, descriptive title so the session is easy to scan later.' : 'Please enter a session name before saving.'}
        </p>
      </form>
    </Dialog>
  );
}

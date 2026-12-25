'use client';

import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Globe, Server } from 'lucide-react';
import { Button, Dialog, Field, field } from '@/components/ui';

interface Props {
  open: boolean;
  title: string;
  /** Optional supporting copy shown above the input. */
  description?: string;
  /** Label rendered above the text input. Defaults to "Value". */
  label?: string;
  placeholder?: string;
  defaultValue?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** Helper text rendered below the input when the value is valid. */
  helperText?: string;
  /**
   * When provided, render selectable buttons instead of a text input.
   * Each click resolves the prompt with the associated value.
   */
  choices?: Array<{
    value: string;
    label: string;
    description?: string;
    icon?: ReactNode;
  }>;
  /** When provided, called with the trimmed value. Return an error message to block submit. */
  validate?: (value: string) => string | null;
  /**
   * When true, the input contents are selected on open so the user can immediately overwrite the
   * default value (mirrors the behaviour of `window.prompt`).
   */
  selectOnOpen?: boolean;
  onConfirm: (value: string) => void;
  onCancel: () => void;
}

/**
 * The in-app replacement for `window.prompt`: one text field, validation, and Enter to save.
 * Escape and the close button cancel through the shared Dialog.
 */
export function PromptDialog({
  open,
  title,
  description,
  label = 'Value',
  placeholder,
  defaultValue = '',
  confirmLabel = 'Save',
  cancelLabel = 'Cancel',
  helperText,
  choices,
  validate,
  selectOnOpen = true,
  onConfirm,
  onCancel,
}: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [value, setValue] = useState(defaultValue);
  const formId = useId();

  useEffect(() => {
    if (open) setValue(defaultValue);
  }, [defaultValue, open]);

  const trimmed = useMemo(() => value.trim(), [value]);
  const validationError = useMemo(() => {
    if (choices?.length) return null;
    if (!validate) return null;
    return validate(trimmed);
  }, [choices?.length, trimmed, validate]);
  const canSubmit = choices?.length ? false : trimmed.length > 0 && !validationError;

  useEffect(() => {
    if (!open || choices?.length) return;
    const id = window.requestAnimationFrame(() => {
      const input = inputRef.current;
      if (!input) return;
      input.focus();
      if (selectOnOpen) input.select();
    });
    return () => window.cancelAnimationFrame(id);
  }, [choices?.length, open, selectOnOpen]);

  if (!open) return null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (canSubmit) onConfirm(trimmed);
  };

  const hasChoices = Boolean(choices?.length);

  return (
    <Dialog
      title={title}
      description={description}
      onClose={onCancel}
      width={480}
      actions={
        <>
          <Button onClick={onCancel}>{cancelLabel}</Button>
          {!hasChoices && (
            <Button type="submit" form={formId} tone="go" filled disabled={!canSubmit}>
              {confirmLabel}
            </Button>
          )}
        </>
      }
    >
      {hasChoices ? (
        <div className="grid gap-2 sm:grid-cols-2">
          {choices!.map((choice) => (
            <button
              key={choice.value}
              type="button"
              onClick={() => onConfirm(choice.value)}
              className="ui-target flex min-h-24 flex-col justify-between gap-2 rounded-lg border border-ink-700 bg-ink-950 px-4 py-3 text-left text-ink-100 transition-colors hover:border-accent/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span className="flex items-center gap-2">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-ink-700 bg-ink-900 text-accent">
                  {choice.icon ?? (choice.value === 'local' ? <Server size={16} aria-hidden /> : <Globe size={16} aria-hidden />)}
                </span>
                <span className="text-[13px] font-medium">{choice.label}</span>
              </span>
              {choice.description && <span className="text-[13px] leading-5 text-ink-400">{choice.description}</span>}
            </button>
          ))}
        </div>
      ) : (
        <form id={formId} onSubmit={submit} className="space-y-2">
          <Field label={label}>
            <input
              ref={inputRef}
              id="codoptic-prompt-dialog-input"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              placeholder={placeholder}
              aria-invalid={Boolean(validationError)}
              className={`${field} min-h-10 ${validationError ? 'border-danger/70' : ''}`}
            />
          </Field>
          <p role={validationError ? 'alert' : undefined} className={`min-h-5 text-[13px] leading-5 ${validationError ? 'text-danger' : 'text-ink-400'}`}>
            {validationError ?? helperText ?? '\u00A0'}
          </p>
        </form>
      )}
    </Dialog>
  );
}

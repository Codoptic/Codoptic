'use client';

import { Button, Dialog, type Tone } from '@/components/ui';

interface Props {
  open: boolean;
  title: string;
  /** Say what will happen, and whether it can be undone. */
  message: string;
  /** Label for the confirm button. Defaults to "Delete". */
  confirmLabel?: string;
  /** Colour of the confirm button. Defaults to stop (danger), for deletes. */
  tone?: Tone;
  onConfirm: () => void;
  onCancel: () => void;
}

/** A confirmation before anything is deleted or written into the person's files. Cancel has focus, so a stray Enter changes nothing. */
export function ConfirmDialog({ open, title, message, confirmLabel = 'Delete', tone = 'stop', onConfirm, onCancel }: Props) {
  if (!open) return null;
  return (
    <Dialog
      title={title}
      onClose={onCancel}
      width={440}
      actions={
        <>
          <Button autoFocus onClick={onCancel}>Cancel</Button>
          <Button tone={tone} filled onClick={onConfirm}>{confirmLabel}</Button>
        </>
      }
    >
      <p className="whitespace-pre-wrap leading-6 text-ink-300">{message}</p>
    </Dialog>
  );
}

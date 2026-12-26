'use client';

import { useEffect } from 'react';
import { AlertTriangle, CheckCircle2, Info } from 'lucide-react';
import { Button, Dialog } from '@/components/ui';

export type AlertDialogVariant = 'info' | 'success' | 'warning' | 'error';

interface Props {
  open: boolean;
  title: string;
  message: string;
  variant?: AlertDialogVariant;
  confirmLabel?: string;
  onClose: () => void;
}

const VARIANT: Record<AlertDialogVariant, { className: string; Icon: typeof Info }> = {
  info: { className: 'text-accent', Icon: Info },
  success: { className: 'text-accent-cool', Icon: CheckCircle2 },
  warning: { className: 'text-warn', Icon: AlertTriangle },
  error: { className: 'text-danger', Icon: AlertTriangle },
};

/** A message the person must read. Enter and Escape both close it; it changes nothing on its own. */
export function AlertDialog({ open, title, message, variant = 'info', confirmLabel = 'OK', onClose }: Props) {
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      // A press that finishes an input-method composition is not a choice.
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, open]);

  if (!open) return null;
  const { className, Icon } = VARIANT[variant];

  return (
    <Dialog title={title} onClose={onClose} width={440} actions={<Button tone="go" filled onClick={onClose}>{confirmLabel}</Button>}>
      <div className="flex gap-3">
        <Icon size={18} aria-hidden className={`mt-0.5 shrink-0 ${className}`} />
        <p className="whitespace-pre-wrap leading-6 text-ink-300">{message}</p>
      </div>
    </Dialog>
  );
}

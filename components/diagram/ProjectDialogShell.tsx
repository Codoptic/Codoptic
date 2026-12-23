'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

interface ProjectDialogShellProps {
  open: boolean;
  title: string;
  /** Short line under the title, for context such as the current project name. */
  description?: string;
  onClose: () => void;
  children: ReactNode;
  /** Wide enough for comparisons and tables. */
  wide?: boolean;
}

/**
 * A native <dialog> with a visible title and a 36px close button. Escape closes it through the browser's own cancel
 * event, and focus returns to the element that opened it when the dialog closes.
 */
export function ProjectDialogShell({ open, title, description, onClose, children, wide = false }: ProjectDialogShellProps) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) {
      const opener = document.activeElement as HTMLElement | null;
      if (typeof el.showModal === 'function') el.showModal();
      else el.setAttribute('open', '');
      return () => {
        if (typeof el.close === 'function' && el.open) el.close();
        opener?.focus?.();
      };
    }
    if (!open && el.open) {
      if (typeof el.close === 'function') el.close();
      else el.removeAttribute('open');
    }
    return undefined;
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby="project-dialog-title"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      className={`m-auto max-h-[calc(100vh-2rem)] overflow-hidden rounded-xl border border-accent/20 bg-ink-900 p-0 text-ink-100 shadow-2xl ${
        wide ? 'w-[min(760px,calc(100vw-2rem))]' : 'w-[min(560px,calc(100vw-2rem))]'
      }`}
    >
      {open ? (
        <div className="flex max-h-[calc(100vh-2rem)] flex-col">
          <div className="flex items-start justify-between gap-3 border-b border-accent/15 px-5 py-4">
            <div className="min-w-0">
              <h2 id="project-dialog-title" className="font-luxury text-lg leading-tight text-ink-100">
                {title}
              </h2>
              {description ? <p className="mt-1 text-[13px] text-ink-400">{description}</p> : null}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-accent/15 bg-black/45 text-ink-300 hover:border-accent/45 hover:text-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <X size={16} />
            </button>
          </div>
          <div className="min-h-0 overflow-y-auto px-5 py-4 text-[13px]">{children}</div>
        </div>
      ) : null}
    </dialog>
  );
}

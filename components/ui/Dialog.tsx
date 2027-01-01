'use client';

import { X } from 'lucide-react';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { IconButton } from './Button';

/**
 * The one modal: centred on a wide screen, a sheet from the bottom edge on a phone. The browser's own dialog keeps focus inside
 * and gives it back; the body scrolls, so the title and the actions are always in reach.
 * `bare` drops the header and the body padding, for a surface such as the command palette that draws its own top.
 */
export function Dialog({ title, description, onClose, actions, children, width = 560, bare = false }: { title: string; description?: ReactNode; onClose: () => void; actions?: ReactNode; children?: ReactNode; width?: number; bare?: boolean }) {
  const box = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const dialog = box.current;
    if (dialog && !dialog.open) dialog.showModal();
    // The browser gives focus to the first control, the close button. React focuses `autoFocus` before the dialog is open and leaves no
    // attribute, so a field that is to be typed in at once is marked with data-autofocus.
    dialog?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      dialog?.close();
      // When the dialog goes with focus inside it, the browser gives focus to nothing, so a keyboard user is left on the page. Give it to
      // the control marked data-dialog-return (the one that opened the surface), if there is one.
      if (!document.activeElement || document.activeElement === document.body) {
        document.querySelector<HTMLElement>('[data-dialog-return]')?.focus();
      }
    };
  }, []);
  return (
    <dialog
      ref={box}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        close.current();
      }}
      onMouseDown={(event) => event.target === event.currentTarget && close.current()}
      style={{ maxWidth: width }}
      className="ui-dialog m-auto w-[calc(100vw-32px)] overflow-hidden rounded-xl border border-ink-700 bg-ink-900 p-0 text-sm text-ink-200 shadow-2xl"
    >
      <div className="flex max-h-[inherit] flex-col">
        {bare ? (
          <h2 id={titleId} className="sr-only">
            {title}
          </h2>
        ) : (
          <header className="flex shrink-0 items-start gap-3 border-b border-ink-700 py-3 pl-5 pr-3">
            <div className="min-w-0 flex-1 pt-1.5">
              <h2 id={titleId} className="text-base font-semibold leading-6 text-ink-100">{title}</h2>
              {description && <div className="mt-0.5 leading-5 text-ink-400">{description}</div>}
            </div>
            <IconButton icon={X} label="Close" shortcut="Esc" side="bottom" onClick={() => close.current()} />
          </header>
        )}
        {children !== undefined && <div className={`min-h-0 flex-1 overflow-y-auto ${bare ? '' : 'px-5 py-4'}`}>{children}</div>}
        {actions && <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-ink-700 px-5 py-3">{actions}</footer>}
      </div>
    </dialog>
  );
}

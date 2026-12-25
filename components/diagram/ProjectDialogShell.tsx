'use client';

import type { ReactNode } from 'react';
import { Dialog } from '@/components/ui';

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
 * The project dialogs (Projects, Versions) on the shared Dialog: centred on a wide screen, a sheet from the bottom on a phone.
 * Escape closes it, and focus returns to the element that opened it.
 */
export function ProjectDialogShell({ open, title, description, onClose, children, wide = false }: ProjectDialogShellProps) {
  if (!open) return null;
  return (
    <Dialog title={title} description={description} onClose={onClose} width={wide ? 760 : 560}>
      {children}
    </Dialog>
  );
}

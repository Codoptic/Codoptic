'use client';

import { Plus } from 'lucide-react';
import { Menu, type MenuItem } from '@/components/ui/Menu';
import { Tooltip } from '@/components/ui';

const BUTTON = 'inline-flex h-8 min-w-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2 text-sm text-ink-300 hover:bg-ink-800 hover:text-ink-100 disabled:opacity-40 max-md:h-11 max-md:min-w-11 focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent';

/** The plus button that opens the Insert menu. The key I opens it from the canvas (see `data-insert-trigger`). */
export function InsertMenu({ items }: { items: MenuItem[] }) {
  return (
    <Menu
      label="Insert"
      items={items}
      align="end"
      trigger={(props) => (
        <Tooltip text="Insert" shortcut="I">
          <button {...props} type="button" aria-label="Insert" data-insert-trigger="" className={BUTTON}>
            <Plus size={16} strokeWidth={1.8} aria-hidden />
          </button>
        </Tooltip>
      )}
    />
  );
}

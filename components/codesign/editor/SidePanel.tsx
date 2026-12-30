'use client';

import type { BoxReport } from '@/lib/codesign/preview';
import type { Design, DesignOp } from '@/lib/codesign/types';
import { PANELS } from './panels/registry';
import type { PanelProps } from './panels/types';

interface Props {
  design: Design;
  tab: string;
  onTab: (tab: string) => void;
  board: string | null;
  selected: string[];
  measured: Record<string, Record<string, BoxReport>>;
  select: (board: string, element: string | null) => void;
  selectElements?: (board: string, elements: string[]) => void;
  apply: (ops: DesignOp[], label: string, merge?: string) => void;
  draftText?: { text: string; nonce: number };
  draft: (text: string) => void;
  onClose: () => void;
}

/** The right-hand panel of the editor. Its tabs and bodies come from the registry in ./panels/registry.ts. */
export function SidePanel(props: Props) {
  const { tab, onTab, onClose } = props;
  const current = PANELS.find((p) => p.id === tab) ?? PANELS[0]!;
  const shared: PanelProps = {
    design: props.design,
    board: props.board,
    selected: props.selected,
    measured: props.measured,
    select: props.select,
    selectElements: props.selectElements,
    apply: props.apply,
    draft: props.draft,
    draftText: props.draftText,
  };
  const Body = current.component;
  return (
    <aside aria-label="Design panel" className="flex h-full min-h-0 w-full flex-col border-l border-ink-800 bg-ink-900 md:w-[340px]">
      <div className="flex items-center justify-between gap-2 border-b border-ink-800 px-2 py-1">
        <div role="tablist" aria-label="Panel" className="flex min-w-0 flex-wrap gap-1">
          {PANELS.map((t) => {
            const Icon = t.icon;
            const open = current.id === t.id;
            // Icons with a tooltip and an accessible name; only the open tab shows its name, so the row never runs sideways.
            return (
              <button
                key={t.id}
                role="tab"
                type="button"
                aria-selected={open}
                aria-label={t.label}
                title={t.label}
                onClick={() => onTab(t.id)}
                className={`flex min-h-9 min-w-9 items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 text-sm focus-visible:outline-2 focus-visible:outline-accent md:min-h-9 ${open ? 'bg-ink-800 text-ink-100' : 'text-ink-400 hover:text-ink-100'}`}
              >
                <Icon size={16} strokeWidth={1.8} aria-hidden />
                {open ? <span>{t.label}</span> : null}
              </button>
            );
          })}
        </div>
        <button type="button" onClick={onClose} aria-label="Close the panel" className="min-h-9 min-w-9 rounded-md text-ink-400 hover:text-ink-100 md:min-h-0 md:min-w-0 md:px-2">×</button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <Body {...shared} />
      </div>
    </aside>
  );
}

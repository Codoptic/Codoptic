'use client';

import { useRef, useState, type KeyboardEvent } from 'react';
import { MoreHorizontal } from 'lucide-react';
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

/**
 * The right-hand panel of the editor. Its tabs and bodies come from the registry in ./panels/registry.ts. One row: the
 * primary panels as icon tabs with names on hover and for screen readers, the rest behind one More menu, the close button
 * on the same line. Arrow keys move between the tabs.
 */
export function SidePanel(props: Props) {
  const { tab, onTab, onClose } = props;
  const current = PANELS.find((p) => p.id === tab) ?? PANELS[0]!;
  const primary = PANELS.filter((p) => p.primary);
  const rest = PANELS.filter((p) => !p.primary);
  const [menu, setMenu] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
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
  const inRest = rest.some((p) => p.id === current.id);
  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = primary.length - 1;
    const next = e.key === 'ArrowRight' ? (index === last ? 0 : index + 1) : e.key === 'ArrowLeft' ? (index === 0 ? last : index - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? last : -1;
    if (next < 0) return;
    e.preventDefault();
    onTab(primary[next]!.id);
    tabRefs.current[next]?.focus();
  };
  return (
    <aside aria-label="Design panel" className="flex h-full min-h-0 w-full flex-col border-l border-ink-800 bg-ink-900 md:w-[340px]">
      <div className="flex items-center gap-1 border-b border-ink-800 px-2 py-1">
        <div role="tablist" aria-label="Panel" className="flex min-w-0 flex-1 items-center gap-1">
          {primary.map((t, index) => {
            const Icon = t.icon;
            const open = current.id === t.id;
            return (
              <button
                key={t.id}
                ref={(el) => { tabRefs.current[index] = el; }}
                role="tab"
                type="button"
                aria-selected={open}
                aria-label={t.label}
                title={t.label}
                tabIndex={open ? 0 : -1}
                onClick={() => onTab(t.id)}
                onKeyDown={(e) => onTabKey(e, index)}
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-accent md:h-9 md:w-9 ${open ? 'bg-ink-800 text-ink-100' : 'text-ink-400 hover:text-ink-100'}`}
              >
                <Icon size={18} strokeWidth={1.8} aria-hidden />
              </button>
            );
          })}
        </div>
        <div className="relative shrink-0">
          <button
            ref={moreRef}
            type="button"
            aria-haspopup="menu"
            aria-expanded={menu}
            aria-label="More panels"
            title="More panels"
            onClick={() => setMenu((m) => !m)}
            className={`flex h-11 w-11 items-center justify-center rounded-md focus-visible:outline-2 focus-visible:outline-accent md:h-9 md:w-9 ${inRest ? 'bg-ink-800 text-ink-100' : 'text-ink-400 hover:text-ink-100'}`}
          >
            {inRest ? <current.icon size={18} strokeWidth={1.8} aria-hidden /> : <MoreHorizontal size={18} strokeWidth={1.8} aria-hidden />}
          </button>
          {menu ? (
            <ul
              role="menu"
              aria-label="More panels"
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                setMenu(false);
                moreRef.current?.focus();
              }}
              className="absolute right-0 top-full z-10 mt-1 w-44 rounded-md border border-ink-700 bg-ink-900 p-1 shadow-lg"
            >
              {rest.map((p) => {
                const Icon = p.icon;
                return (
                  <li key={p.id} role="none">
                    <button
                      role="menuitem"
                      type="button"
                      onClick={() => { setMenu(false); onTab(p.id); }}
                      className={`flex min-h-11 w-full items-center gap-2 rounded px-2 text-left text-sm md:min-h-9 hover:bg-ink-800 focus-visible:outline-2 focus-visible:outline-accent ${current.id === p.id ? 'text-ink-100' : 'text-ink-300'}`}
                    >
                      <Icon size={16} strokeWidth={1.8} aria-hidden />
                      {p.label}
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </div>
        <button type="button" onClick={onClose} aria-label="Close the panel" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-ink-400 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-accent md:h-9 md:w-9">×</button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto">
        <Body {...shared} />
      </div>
    </aside>
  );
}

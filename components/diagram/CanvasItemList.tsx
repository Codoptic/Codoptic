'use client';

import type { Diagram } from '@/lib/ir/types';
import { useDiagramStore } from '@/lib/state/store';

/**
 * Every box and group as a button, so a keyboard can select them: the drawing itself has no focusable items. The list stays
 * hidden until one of its buttons has focus, then shows at the top-left of the canvas.
 */
export function CanvasItemList({ diagram }: { diagram: Diagram }) {
  const setSelection = useDiagramStore((s) => s.setSelection);
  const clearMultiSelection = useDiagramStore((s) => s.clearMultiSelection);
  const items = [
    ...diagram.groups.map((group) => ({ id: group.id, kind: 'group' as const, text: group.label ?? group.name })),
    ...diagram.nodes.map((node) => ({ id: node.id, kind: 'node' as const, text: node.label ?? node.name })),
  ];
  if (items.length === 0) return null;
  return (
    <nav
      aria-label="Diagram items"
      // A press on an item must not reach the canvas, which would clear the selection before the click selects the item.
      onPointerDown={(event) => event.stopPropagation()}
      className="sr-only focus-within:not-sr-only focus-within:absolute focus-within:left-2 focus-within:top-2 focus-within:z-20 focus-within:max-h-[60%] focus-within:w-56 focus-within:overflow-y-auto focus-within:rounded-lg focus-within:border focus-within:border-ink-700 focus-within:bg-ink-900 focus-within:p-1 focus-within:shadow-2xl"
    >
      <ul>
        {items.map((item) => (
          <li key={`${item.kind}:${item.id}`}>
            <button
              type="button"
              onClick={() => {
                setSelection({ id: item.id, kind: item.kind });
                clearMultiSelection();
              }}
              className="ui-row block w-full truncate rounded-md px-2.5 py-1.5 text-left text-[13px] text-ink-100 hover:bg-ink-800 focus-visible:outline focus-visible:-outline-offset-2 focus-visible:outline-2 focus-visible:outline-accent"
            >
              {item.text}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

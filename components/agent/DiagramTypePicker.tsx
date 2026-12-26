'use client';

import { ArrowRightLeft, Boxes, Server, Table2, Workflow } from 'lucide-react';
import { useDiagramStore } from '@/lib/state/store';

const KINDS = [
  { id: 'architecture', label: 'Architecture', hint: 'The system and its parts', icon: Boxes },
  { id: 'sequence', label: 'Sequence', hint: 'Who calls whom, in order', icon: ArrowRightLeft },
  { id: 'class', label: 'Class', hint: 'Entities, fields and links', icon: Table2 },
  { id: 'data-flow', label: 'Data flow', hint: 'From source to destination', icon: Workflow },
  { id: 'deployment', label: 'Deployment', hint: 'Environments and services', icon: Server },
] as const;

export const DIAGRAM_KIND_LABEL: Record<string, string> = Object.fromEntries(KINDS.map((k) => [k.id, k.label]));

export function DiagramTypePicker() {
  const kind = useDiagramStore((s) => s.diagramType);
  const setKind = useDiagramStore((s) => s.setDiagramType);

  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-medium text-ink-300">Diagram type</legend>
      <div className="grid gap-1 sm:grid-cols-2">
        {KINDS.map((k) => (
          <label key={k.id} className="ui-target relative flex min-h-12 cursor-pointer items-start gap-2.5 rounded-lg px-3 py-2 hover:bg-ink-850 has-[:checked]:bg-accent/15 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent">
            <input type="radio" name="diagram-type" checked={kind === k.id} onChange={() => setKind(k.id)} aria-describedby={`diagram-type-${k.id}`} className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0" />
            <k.icon size={16} aria-hidden className={`mt-0.5 shrink-0 ${kind === k.id ? 'text-accent' : 'text-ink-400'}`} />
            <span className="min-w-0 text-[13px]">
              <span className="block font-medium text-ink-100">{k.label}</span>
              <span id={`diagram-type-${k.id}`} className="sr-only">{k.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

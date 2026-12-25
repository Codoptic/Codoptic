'use client';

import type { IRGroup } from '@/lib/ir/types';
import { useDiagramStore } from '@/lib/state/store';
import { ColorField, IconField, InspectorHeader, SelectField } from './fields';
import { rewriteDeclProp } from './shared';

const DIRECTIONS = [
  { id: 'DOWN', label: 'Top to bottom' },
  { id: 'RIGHT', label: 'Left to right' },
  { id: 'UP', label: 'Bottom to top' },
  { id: 'LEFT', label: 'Right to left' },
];

export function GroupInspector({ group }: { group: IRGroup }) {
  const dsl = useDiagramStore((s) => s.dslText);
  const setDsl = useDiagramStore((s) => s.setDsl);
  const update = (key: string, value: string) => setDsl(rewriteDeclProp(dsl, group.name, key, value));

  return (
    <div className="space-y-4 p-4">
      <InspectorHeader kind={`Group of ${group.children.length}`}>{group.name}</InspectorHeader>
      <ColorField value={group.color} onChange={(color) => update('color', color)} />
      <IconField value={group.icon} onChange={(icon) => update('icon', icon)} />
      <SelectField label="Direction" value={group.direction ?? 'DOWN'} options={DIRECTIONS} onChange={(direction) => update('direction', direction)} />
    </div>
  );
}

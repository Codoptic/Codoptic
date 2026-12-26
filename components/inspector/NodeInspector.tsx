'use client';

import { NodeSourceLink } from '@/components/diagram/NodeSourceLink';
import { NodeSnippet } from '@/components/diagram/NodeSnippet';
import { Field, field } from '@/components/ui';
import { NODE_SHAPES, type IRNode } from '@/lib/ir/types';
import { useDiagramStore } from '@/lib/state/store';
import { ColorField, IconField, InspectorHeader, SelectField } from './fields';
import { rewriteDeclProp } from './shared';

const SHAPES = [...new Set<string>([...NODE_SHAPES, 'class', 'participant'])].map((shape) => ({ id: shape, label: shape }));

export function NodeInspector({ node }: { node: IRNode }) {
  const dsl = useDiagramStore((s) => s.dslText);
  const setDsl = useDiagramStore((s) => s.setDsl);
  const update = (key: string, value: string) => setDsl(rewriteDeclProp(dsl, node.name, key, value));

  return (
    <div className="space-y-4 p-4">
      <InspectorHeader kind="Node">{node.name}</InspectorHeader>
      <NodeSourceLink node={node} />
      <NodeSnippet node={node} />
      <Field label="Label">
        <input key={node.id} defaultValue={node.label ?? ''} onBlur={(event) => event.target.value !== (node.label ?? '') && update('label', event.target.value)} className={field} placeholder="Uses the name" />
      </Field>
      <ColorField value={node.color} onChange={(color) => update('color', color)} />
      <IconField value={node.icon} onChange={(icon) => update('icon', icon)} />
      <SelectField label="Shape" value={node.shape ?? 'rect'} options={SHAPES} onChange={(shape) => update('shape', shape)} />
    </div>
  );
}

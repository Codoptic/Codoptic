'use client';

import type { ReactNode } from 'react';
import { Field, field } from '@/components/ui';
import { hex } from '@/lib/ir/colors';
import { COLORS, ICONS } from './shared';

/** What is selected, and its name as written in the diagram's code. */
export function InspectorHeader({ kind, children }: { kind: string; children: ReactNode }) {
  return (
    <header>
      <p className="text-[13px] text-ink-400">{kind}</p>
      <h3 className="break-words font-mono text-sm font-medium text-ink-100">{children}</h3>
    </header>
  );
}

export function ColorField({ value, onChange }: { value?: string | null; onChange: (color: string) => void }) {
  return (
    <fieldset>
      <legend className="mb-1.5 text-[13px] font-medium text-ink-300">Colour</legend>
      <div className="flex flex-wrap gap-1.5">
        {COLORS.map((color) => (
          <label key={color} title={color} className="ui-target relative inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-md has-[:checked]:bg-ink-700 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent">
            <input type="radio" name="inspector-colour" aria-label={color} checked={value === color} onChange={() => onChange(color)} className="absolute inset-0 m-0 h-full w-full cursor-pointer opacity-0" />
            <span aria-hidden className="h-5 w-5 rounded-full border border-ink-600" style={{ background: hex(color) }} />
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function SelectField({ label, value, options, onChange }: { label: string; value: string; options: ReadonlyArray<{ id: string; label: string }>; onChange: (id: string) => void }) {
  return (
    <Field label={label}>
      <select value={value} onChange={(event) => onChange(event.target.value)} className={field}>
        {options.map((option) => (
          <option key={option.id} value={option.id}>{option.label}</option>
        ))}
      </select>
    </Field>
  );
}

export function IconField({ value, onChange }: { value?: string | null; onChange: (icon: string) => void }) {
  return <SelectField label="Icon" value={value ?? ''} options={[{ id: '', label: 'None' }, ...ICONS.map((icon) => ({ id: icon, label: icon }))]} onChange={onChange} />;
}

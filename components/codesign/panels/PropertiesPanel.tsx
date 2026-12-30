'use client';

/**
 * Properties for the selected element or elements. Every field reads the same value across the selection (Mixed when they
 * differ) and writes one change per field. A drag, or a run of arrow presses, is one History step through its merge key.
 */
import { useMemo, type ReactNode } from 'react';
import type { Board, Design, DesignElement, DesignOp, Token } from '@/lib/codesign/types';
import { findElement } from '@/components/codesign/editor/elements';
import { fieldValue, positionOf, positionOps, styleOps, tokenNameOf, tokensFor, type FieldValue } from '@/lib/codesign/panels/properties';
import { ChoiceField, ColourField, NumberField, TextField, CONTROL } from './fields';

export interface Selection {
  board: string;
  ids: string[];
}

export interface PropertiesPanelProps {
  design: Design;
  designId: string;
  selection: Selection | null;
  /** Applies one change. `merge` joins a gesture into one History step. */
  apply: (ops: DesignOp[], label: string, merge?: string) => void;
}

const SHADOWS = [
  { value: 'none', label: 'None' },
  { value: '0 1px 2px rgba(0, 0, 0, 0.12)', label: 'Soft' },
  { value: '0 4px 12px rgba(0, 0, 0, 0.16)', label: 'Medium' },
  { value: '0 12px 32px rgba(0, 0, 0, 0.24)', label: 'Strong' },
];
const OBJECT_POSITION = [
  { value: '50% 50%', label: 'Centre' },
  { value: '50% 0%', label: 'Top' },
  { value: '50% 100%', label: 'Bottom' },
  { value: '0% 50%', label: 'Left' },
  { value: '100% 50%', label: 'Right' },
];
const ALIGN = [
  { value: 'flex-start', label: 'Start' },
  { value: 'center', label: 'Centre' },
  { value: 'flex-end', label: 'End' },
  { value: 'stretch', label: 'Stretch' },
];
const JUSTIFY = [
  { value: 'flex-start', label: 'Start' },
  { value: 'center', label: 'Centre' },
  { value: 'flex-end', label: 'End' },
  { value: 'space-between', label: 'Space between' },
];

/** The value of a field across the elements. X and Y are offsets, read from the transform. */
function readField(elements: DesignElement[], prop: string): FieldValue {
  if (prop === 'x' || prop === 'y') {
    return fieldValue(elements.map((e) => ({ ...e, style: { [prop]: `${positionOf(e)[prop]}px` } })), prop);
  }
  return fieldValue(elements, prop);
}

/** The design token a value points at, resolved to its value so a number field can show it. */
function resolved(tokens: Token[], value: FieldValue): string | undefined {
  if (value.state !== 'same') return undefined;
  const name = tokenNameOf(value.value);
  return name ? tokens.find((t) => t.name === name)?.value : undefined;
}

export function PropertiesPanel({ design, designId, selection, apply }: PropertiesPanelProps) {
  const board: Board | undefined = selection ? design.boards.find((b) => b.id === selection.board) : undefined;
  const elements = useMemo<DesignElement[]>(() => {
    if (!board || !selection) return [];
    return selection.ids.map((id) => findElement(board.root, id)).filter((e): e is DesignElement => Boolean(e));
  }, [board, selection]);

  if (!board || !elements.length) {
    return (
      <section aria-label="Properties" className="p-3 text-sm text-ink-300">
        <p>Select an element on a board to see its properties.</p>
      </section>
    );
  }

  const locked = elements.some((e) => e.locked);
  const tokens = design.tokens;
  const title = elements.length === 1 ? (elements[0]!.name ?? elements[0]!.tag) : `${elements.length} elements`;
  const pictures = elements.some((e) => e.tag === 'img' || e.tag === 'video');
  const links = elements.some((e) => e.tag === 'a');

  /** Writes one property to every selected element. */
  const write = (prop: string, css: string, merge?: string) => {
    const name = LABEL_OF[prop] ?? prop;
    if (prop === 'x' || prop === 'y') {
      apply(positionOps(board.id, elements, prop, css), `Changed ${name.toLowerCase()}`, merge);
      return;
    }
    apply(styleOps(board.id, elements, { [prop]: css }), `Changed ${name.toLowerCase()}`, merge);
  };
  const attr = (name: string, value: string, label: string, merge?: string) => {
    apply(elements.map((e) => ({ op: 'attrs' as const, board: board.id, id: e.id, set: { [name]: value } })), `Changed the ${label.toLowerCase()}`, merge);
  };
  const field = (prop: string) => ({ value: readField(elements, prop), disabled: locked });

  return (
    <section aria-label="Properties" className="space-y-5 p-3 text-sm text-ink-100">
      <header className="flex min-w-0 items-baseline justify-between gap-2">
        <h2 className="min-w-0 truncate text-sm font-semibold">{title}</h2>
        {locked ? <span className="text-xs text-ink-400">Locked</span> : null}
      </header>

      <Group title="Position and size">
        <div className="grid grid-cols-2 gap-2">
          <NumberField id="prop-x" label="X" {...field('x')} onChange={(v, m) => write('x', v, m)} unit="px" />
          <NumberField id="prop-y" label="Y" {...field('y')} onChange={(v, m) => write('y', v, m)} unit="px" />
          <NumberField id="prop-w" label="Width" {...field('width')} onChange={(v, m) => write('width', v, m)} min={0} tokens={[]} />
          <NumberField id="prop-h" label="Height" {...field('height')} onChange={(v, m) => write('height', v, m)} min={0} tokens={[]} />
        </div>
      </Group>

      <Group title="Layout">
        <ChoiceField id="prop-direction" label="Direction" value={readField(elements, 'flex-direction')} disabled={locked} options={[{ value: 'row', label: 'Row' }, { value: 'column', label: 'Column' }]} onChange={(v) => { apply(elements.map((e) => ({ op: 'style' as const, board: board.id, id: e.id, set: { display: 'flex', 'flex-direction': v } })), `Changed the direction to ${v}`); }} />
        <div className="grid grid-cols-2 gap-2">
          <NumberField id="prop-gap" label="Gap" {...field('gap')} onChange={(v, m) => write('gap', v, m)} min={0} tokens={tokensFor(tokens, 'space')} resolved={resolved(tokens, readField(elements, 'gap'))} />
          <NumberField id="prop-padding" label="Padding" {...field('padding')} onChange={(v, m) => write('padding', v, m)} min={0} tokens={tokensFor(tokens, 'space')} resolved={resolved(tokens, readField(elements, 'padding'))} />
        </div>
        <ChoiceField id="prop-align" label="Align across" value={readField(elements, 'align-items')} disabled={locked} options={ALIGN} onChange={(v) => write('align-items', v)} />
        <ChoiceField id="prop-justify" label="Distribute" value={readField(elements, 'justify-content')} disabled={locked} options={JUSTIFY} onChange={(v) => write('justify-content', v)} />
        <ChoiceField id="prop-wrap" label="Wrap" value={readField(elements, 'flex-wrap')} disabled={locked} options={[{ value: 'nowrap', label: 'No wrap' }, { value: 'wrap', label: 'Wrap' }]} onChange={(v) => write('flex-wrap', v)} />
      </Group>

      <Group title="Text">
        <TextField id="prop-font" label="Font" {...field('font-family')} onChange={(v) => write('font-family', v)} placeholder="Font name" tokens={tokensFor(tokens, 'font')} />
        <div className="grid grid-cols-2 gap-2">
          <NumberField id="prop-size" label="Size" {...field('font-size')} onChange={(v, m) => write('font-size', v, m)} min={1} tokens={tokensFor(tokens, 'size')} resolved={resolved(tokens, readField(elements, 'font-size'))} />
          <ChoiceField id="prop-weight" label="Weight" {...field('font-weight')} onChange={(v) => write('font-weight', v)} options={[300, 400, 500, 600, 700, 800].map((w) => ({ value: String(w), label: String(w) }))} />
          <NumberField id="prop-line" label="Line height" {...field('line-height')} onChange={(v, m) => write('line-height', v, m)} unit="" min={0} />
          <NumberField id="prop-tracking" label="Letter spacing" {...field('letter-spacing')} onChange={(v, m) => write('letter-spacing', v, m)} />
        </div>
        <ChoiceField id="prop-align-text" label="Text alignment" {...field('text-align')} onChange={(v) => write('text-align', v)} options={[{ value: 'left', label: 'Left' }, { value: 'center', label: 'Centre' }, { value: 'right', label: 'Right' }, { value: 'justify', label: 'Justify' }]} />
        <ColourField id="prop-text-colour" label="Text colour" {...field('color')} tokens={tokens.filter((t) => t.kind === 'colour')} onChange={(v) => write('color', v)} />
      </Group>

      <Group title="Fill">
        <ColourField id="prop-fill" label="Fill colour" {...field('background-color')} tokens={tokens.filter((t) => t.kind === 'colour')} onChange={(v) => write('background-color', v)} />
      </Group>

      <Group title="Border">
        <div className="grid grid-cols-2 gap-2">
          <NumberField id="prop-border-w" label="Width" {...field('border-width')} onChange={(v, m) => write('border-width', v, m)} min={0} />
          <ChoiceField id="prop-border-style" label="Style" {...field('border-style')} onChange={(v) => write('border-style', v)} options={[{ value: 'none', label: 'None' }, { value: 'solid', label: 'Solid' }, { value: 'dashed', label: 'Dashed' }, { value: 'dotted', label: 'Dotted' }]} />
        </div>
        <ColourField id="prop-border-colour" label="Border colour" {...field('border-color')} tokens={tokens.filter((t) => t.kind === 'colour')} onChange={(v) => write('border-color', v)} />
      </Group>

      <Group title="Corners">
        <NumberField id="prop-radius" label="Radius" {...field('border-radius')} onChange={(v, m) => write('border-radius', v, m)} min={0} tokens={tokensFor(tokens, 'radius')} resolved={resolved(tokens, readField(elements, 'border-radius'))} />
      </Group>

      <Group title="Shadow">
        <ChoiceField id="prop-shadow" label="Shadow" {...field('box-shadow')} onChange={(v) => write('box-shadow', v === 'none' ? '' : v)} options={SHADOWS} />
      </Group>

      <Group title="Opacity">
        <NumberField id="prop-opacity" label="Opacity" {...field('opacity')} onChange={(v, m) => write('opacity', v, m)} scale={100} unit="%" min={0} max={100} />
      </Group>

      {pictures ? (
        <Group title="Picture">
          <ChoiceField id="prop-fit" label="Fit" {...field('object-fit')} onChange={(v) => write('object-fit', v)} options={[{ value: 'cover', label: 'Fill and crop' }, { value: 'contain', label: 'Fit inside' }, { value: 'fill', label: 'Stretch' }, { value: 'none', label: 'Original size' }]} />
          <ChoiceField id="prop-crop" label="Crop position" {...field('object-position')} onChange={(v) => write('object-position', v)} options={OBJECT_POSITION} />
          <TextField id="prop-alt" label="Alt text" value={readAttr(elements, 'alt')} onChange={(v) => attr('alt', v, 'alt text')} placeholder="Describe the picture" disabled={locked} />
          <ReplacePicture designId={designId} disabled={locked} onReplace={(assetId) => apply(elements.filter((e) => e.tag === 'img').map((e) => ({ op: 'attrs' as const, board: board.id, id: e.id, set: { src: `asset:${assetId}` } })), 'Replaced the picture')} />
        </Group>
      ) : null}

      {links ? (
        <Group title="Link">
          <TextField id="prop-link" label="Link address" value={readAttr(elements, 'href')} onChange={(v) => attr('href', v, 'link address')} placeholder="https://" disabled={locked} />
        </Group>
      ) : null}
    </section>
  );
}

const LABEL_OF: Record<string, string> = { x: 'X', y: 'Y', width: 'width', height: 'height', gap: 'gap', padding: 'padding', 'font-family': 'font', 'font-size': 'font size', 'font-weight': 'font weight', 'line-height': 'line height', 'letter-spacing': 'letter spacing', 'text-align': 'text alignment', color: 'text colour', 'background-color': 'fill', 'border-width': 'border width', 'border-color': 'border colour', 'border-style': 'border style', 'border-radius': 'radius', 'box-shadow': 'shadow', opacity: 'opacity', 'object-fit': 'fit', 'object-position': 'crop position', 'align-items': 'alignment', 'justify-content': 'distribution', 'flex-wrap': 'wrap' };

function readAttr(elements: DesignElement[], name: string): FieldValue {
  return fieldValue(elements.map((e) => ({ ...e, style: { [name]: e.attrs?.[name] ?? '' } })), name);
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="space-y-2 border-t border-ink-800 pt-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-400">{title}</h3>
      {children}
    </section>
  );
}

/** Replaces a picture with a file the person chooses. The file is stored in the design, then the picture points at it. */
function ReplacePicture({ designId, disabled, onReplace }: { designId: string; disabled: boolean; onReplace: (assetId: string) => void }) {
  return (
    <label className={`${CONTROL} flex cursor-pointer items-center justify-center text-ink-200 ${disabled ? 'opacity-50' : ''}`}>
      Replace picture
      <input
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        className="sr-only"
        disabled={disabled}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          const res = await fetch(`/api/codesign/${designId}/assets`, { method: 'POST', headers: { 'x-file-name': file.name }, body: file });
          const body = await res.json().catch(() => ({}));
          if (res.ok && body.assetId) onReplace(body.assetId);
        }}
      />
    </label>
  );
}

'use client';

/**
 * Properties for the selected element or elements. Only the fields that fit the element are shown: text for an element with
 * words, layout for a row, column or grid, picture and link where they apply. The rest sits under More. Every field reads the
 * value across the selection (Mixed when they differ), shows the value the canvas draws when none is set, and writes one change.
 */
import { useMemo, useState, type ReactNode } from 'react';
import type { BoxReport } from '@/lib/codesign/preview';
import type { Board, Design, DesignElement, DesignOp, Token } from '@/lib/codesign/types';
import { findElement } from '@/components/codesign/editor/elements';
import { layerName } from '@/lib/codesign/panels/layers';
import { contrastNote } from '@/lib/codesign/panels/contrastNote';
import { presetOf, sizeOps } from '@/lib/codesign/panels/boardSize';
import { drawnValue, fieldValue, kindOf, offsetForDrawn, parseNumber, positionOf, positionOps, styleOps, tokensFor, type FieldValue } from '@/lib/codesign/panels/properties';
import { BLANK_SIZES } from '@/components/codesign/home/homeModel';
import { ChoiceField, ColourField, NumberField, TextField, CONTROL } from './fields';
import { LinksGroup } from './LinksGroup';

export interface Selection {
  board: string;
  ids: string[];
}

export interface PropertiesPanelProps {
  design: Design;
  designId: string;
  selection: Selection | null;
  /** Boxes the canvas measured, per board and element: the values it draws. */
  measured?: Record<string, Record<string, BoxReport>>;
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
const KIND_WORD: Record<string, string> = { h1: 'Heading', h2: 'Heading', h3: 'Heading', h4: 'Heading', h5: 'Heading', h6: 'Heading', p: 'Text', span: 'Text', a: 'Link', button: 'Button', img: 'Picture', video: 'Video', svg: 'Icon' };
const LABEL_OF: Record<string, string> = { x: 'X', y: 'Y', width: 'width', height: 'height', gap: 'gap', padding: 'padding', 'font-family': 'font', 'font-size': 'font size', 'font-weight': 'font weight', 'line-height': 'line height', 'letter-spacing': 'letter spacing', 'text-align': 'text alignment', color: 'text colour', 'background-color': 'fill', 'border-width': 'border width', 'border-color': 'border colour', 'border-style': 'border style', 'border-radius': 'radius', 'box-shadow': 'shadow', opacity: 'opacity', 'object-fit': 'fit', 'object-position': 'crop position', 'align-items': 'alignment', 'justify-content': 'distribution', 'flex-wrap': 'wrap', 'flex-direction': 'direction' };

/** The value of a field across the elements. X and Y are offsets, read from the transform. */
function readField(elements: DesignElement[], prop: string): FieldValue {
  if (prop === 'x' || prop === 'y') {
    // An offset of zero is not set by hand, so it is shown as unset (quiet, with no reset).
    const offsets = elements.map((e) => positionOf(e)[prop]);
    if (offsets.every((n) => n === 0)) return { state: 'unset' };
    return fieldValue(elements.map((e) => ({ ...e, style: { [prop]: `${positionOf(e)[prop]}px` } })), prop);
  }
  return fieldValue(elements, prop);
}

function readAttr(elements: DesignElement[], name: string): FieldValue {
  return fieldValue(elements.map((e) => ({ ...e, style: { [name]: e.attrs?.[name] ?? '' } })), name);
}

/** A name for the title: the kind of element, then its name or its words. */
export function titleOf(el: DesignElement): string {
  if (el.name) return el.name;
  const word = KIND_WORD[el.tag];
  const name = layerName(el);
  return word ? `${word}: ${name}` : name;
}

export function PropertiesPanel({ design, designId, selection, measured, apply }: PropertiesPanelProps) {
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
  const first = elements[0]!;
  const box = measured?.[board.id]?.[first.id];
  const kind = kindOf(elements);
  const title = elements.length === 1 ? titleOf(first) : `${elements.length} elements`;
  const colourTokens = tokens.filter((t) => t.kind === 'colour');
  const drawn = (prop: string) => (elements.length === 1 ? drawnValue(box, prop) : undefined);
  // The text colour's contrast against the colour behind the words, shown beside the field. Nothing is shown when either is unknown.
  const colourNow = elements.length === 1 ? readField(elements, 'color') : undefined;
  const textContrast = colourNow?.state === 'same' ? contrastNote(colourNow.value, box?.behind, colourTokens) : null;

  /** Writes one property to every selected element. */
  const write = (prop: string, css: string, merge?: string) => {
    const name = LABEL_OF[prop] ?? prop;
    if (prop === 'x' || prop === 'y') {
      const at = drawnAt(prop);
      if (at !== undefined) {
        const target = parseNumber(css)?.n ?? 0;
        const offset = positionOf(elements[0]!)[prop];
        apply(positionOps(board.id, elements, prop, `${offsetForDrawn(offset, at, target)}px`), `Changed ${name.toLowerCase()}`, merge);
        return;
      }
      apply(positionOps(board.id, elements, prop, css), `Changed ${name.toLowerCase()}`, merge);
      return;
    }
    apply(styleOps(board.id, elements, { [prop]: css }), `Changed ${name.toLowerCase()}`, merge);
  };
  const attr = (name: string, value: string, label: string, merge?: string) => {
    apply(elements.map((e) => ({ op: 'attrs' as const, board: board.id, id: e.id, set: { [name]: value } })), `Changed the ${label.toLowerCase()}`, merge);
  };
  // X and Y show where one element is drawn, so the number is the real position. A typed position is written as the offset that lands there.
  const drawnAt = (prop: 'x' | 'y') => (elements.length === 1 && box ? Math.round(prop === 'x' ? box.x : box.y) : undefined);
  const field = (prop: string) => {
    const at = prop === 'x' || prop === 'y' ? drawnAt(prop) : undefined;
    const value: FieldValue = at !== undefined ? { state: 'same', value: `${at}px` } : readField(elements, prop);
    return { value, disabled: locked, drawn: drawn(prop) };
  };
  const numberOf = (prop: string, opts: { min?: number; tokens?: Token[]; scale?: number; unit?: string; max?: number } = {}) => ({
    ...field(prop),
    onChange: (v: string, m?: string) => write(prop, v, m),
    tokens: opts.tokens ?? [],
    min: opts.min,
    max: opts.max,
    scale: opts.scale,
    unit: opts.unit,
  });

  return (
    <section aria-label="Properties" className="space-y-5 p-3 text-sm text-ink-100">
      <header className="flex min-w-0 items-baseline justify-between gap-2">
        <h2 className="min-w-0 truncate text-sm font-semibold" title={title}>{title}</h2>
        {locked ? <span className="shrink-0 text-xs text-ink-400">Locked</span> : null}
      </header>

      <Group title="Position and size">
        <div className="grid grid-cols-2 gap-x-3 gap-y-2">
          <NumberField id="prop-x" label="X" {...numberOf('x')} unit="px" />
          <NumberField id="prop-y" label="Y" {...numberOf('y')} unit="px" />
          <NumberField id="prop-w" label="Width" {...numberOf('width', { min: 0 })} />
          <NumberField id="prop-h" label="Height" {...numberOf('height', { min: 0 })} />
        </div>
        <NumberField id="prop-rotate" label="Rotation" {...numberOf('rotate', { min: -360, max: 360, unit: 'deg' })} />
      </Group>

      {elements.length === 1 && first.id === board.root.id ? (
        <Group title="Screen size">
          <ChoiceField
            id="prop-board-size"
            label="Size"
            value={presetOf(board, BLANK_SIZES) ? { state: 'same', value: presetOf(board, BLANK_SIZES)!.id } : { state: 'unset' }}
            disabled={locked || board.locked === true}
            onChange={(v) => {
              const preset = BLANK_SIZES.find((p) => p.id === v);
              if (preset) apply(sizeOps(board, preset), 'Changed the screen size');
            }}
            options={BLANK_SIZES.map((p) => ({ value: p.id, label: `${p.label}, ${p.w} × ${p.h}` }))}
          />
          <p className="text-xs text-ink-400">Content is not moved to fit. Check the board after a change.</p>
        </Group>
      ) : null}

      {kind.words ? (
        <Group title="Text">
          <TextField id="prop-font" label="Font" {...field('font-family')} onChange={(v) => write('font-family', v)} placeholder="Font name" tokens={tokensFor(tokens, 'font')} />
          <NumberField id="prop-size" label="Size" {...numberOf('font-size', { min: 1, tokens: tokensFor(tokens, 'size') })} />
          <ColourField id="prop-text-colour" label="Text colour" {...field('color')} tokens={colourTokens} onChange={(v) => write('color', v)} />
          {textContrast ? <p className="text-xs text-ink-300" data-contrast>{textContrast}</p> : null}
        </Group>
      ) : (
        <Group title="Fill">
          <ColourField id="prop-fill" label="Fill colour" {...field('background-color')} tokens={colourTokens} onChange={(v) => write('background-color', v)} />
        </Group>
      )}

      {kind.container ? (
        <Group title="Layout">
          {kind.flex ? <ChoiceField id="prop-direction" label="Direction" {...field('flex-direction')} options={[{ value: 'row', label: 'Row' }, { value: 'column', label: 'Column' }]} onChange={(v) => write('flex-direction', v)} /> : null}
          <NumberField id="prop-gap" label="Gap" {...numberOf('gap', { min: 0, tokens: tokensFor(tokens, 'space') })} />
          <ChoiceField id="prop-align" label="Align across" {...field('align-items')} options={ALIGN} onChange={(v) => write('align-items', v)} />
          <ChoiceField id="prop-justify" label="Distribute" {...field('justify-content')} options={JUSTIFY} onChange={(v) => write('justify-content', v)} />
          {kind.flex ? <ChoiceField id="prop-wrap" label="Wrap" {...field('flex-wrap')} options={[{ value: 'nowrap', label: 'No wrap' }, { value: 'wrap', label: 'Wrap' }]} onChange={(v) => write('flex-wrap', v)} /> : null}
        </Group>
      ) : null}

      {kind.picture ? (
        <Group title="Picture">
          <ChoiceField id="prop-fit" label="Fit" {...field('object-fit')} onChange={(v) => write('object-fit', v)} options={[{ value: 'cover', label: 'Fill and crop' }, { value: 'contain', label: 'Fit inside' }, { value: 'fill', label: 'Stretch' }, { value: 'none', label: 'Original size' }]} />
          <ChoiceField id="prop-crop" label="Crop position" {...field('object-position')} onChange={(v) => write('object-position', v)} options={OBJECT_POSITION} />
          <TextField id="prop-alt" label="Alt text" value={readAttr(elements, 'alt')} disabled={locked} onChange={(v) => attr('alt', v, 'alt text')} placeholder="Describe the picture" />
          <ReplacePicture designId={designId} disabled={locked} onReplace={(assetId) => apply(elements.filter((e) => e.tag === 'img').map((e) => ({ op: 'attrs' as const, board: board.id, id: e.id, set: { src: `asset:${assetId}` } })), 'Replaced the picture')} />
        </Group>
      ) : null}

      {kind.link ? (
        <Group title="Link">
          <LinkAddress id="prop-link" value={readAttr(elements, 'href')} disabled={locked} onChange={(v) => attr('href', v, 'link address')} />
        </Group>
      ) : null}

      {elements.length === 1 ? (
        // Keyed by the element and by what it holds, so a draft or a typed rule never outlives the element it was typed for, and an undo or an agent change shows at once.
        <LinksGroup key={`${board.id}:${first.id}:${JSON.stringify([first.when ?? null, first.interactions ?? []])}`} design={design} board={board} element={first} disabled={locked} apply={apply} />
      ) : null}

      <details className="space-y-4 border-t border-ink-800 pt-3">
        <summary className="min-h-11 cursor-pointer select-none rounded-md px-1 text-xs font-semibold uppercase tracking-wide text-ink-400 hover:text-ink-100 focus-visible:outline-2 focus-visible:outline-accent md:min-h-9">More</summary>
        {kind.words ? (
          <div className="grid grid-cols-2 gap-2">
            <ChoiceField id="prop-weight" label="Weight" {...field('font-weight')} onChange={(v) => write('font-weight', v)} options={[300, 400, 500, 600, 700, 800].map((w) => ({ value: String(w), label: String(w) }))} />
            <NumberField id="prop-line" label="Line height" {...numberOf('line-height', { min: 0, unit: '' })} />
            <NumberField id="prop-tracking" label="Letter spacing" {...numberOf('letter-spacing')} />
            <ChoiceField id="prop-align-text" label="Text alignment" {...field('text-align')} onChange={(v) => write('text-align', v)} options={[{ value: 'left', label: 'Left' }, { value: 'center', label: 'Centre' }, { value: 'right', label: 'Right' }, { value: 'justify', label: 'Justify' }]} />
          </div>
        ) : null}
        {kind.words ? (
          <ColourField id="prop-fill-more" label="Fill colour" {...field('background-color')} tokens={colourTokens} onChange={(v) => write('background-color', v)} />
        ) : null}
        <NumberField id="prop-padding" label="Padding" {...numberOf('padding', { min: 0, tokens: tokensFor(tokens, 'space') })} />
        <div className="grid grid-cols-2 gap-2">
          <NumberField id="prop-border-w" label="Border width" {...numberOf('border-width', { min: 0 })} />
          <ChoiceField id="prop-border-style" label="Border style" {...field('border-style')} onChange={(v) => write('border-style', v)} options={[{ value: 'none', label: 'None' }, { value: 'solid', label: 'Solid' }, { value: 'dashed', label: 'Dashed' }, { value: 'dotted', label: 'Dotted' }]} />
        </div>
        <ColourField id="prop-border-colour" label="Border colour" {...field('border-color')} tokens={colourTokens} onChange={(v) => write('border-color', v)} />
        <NumberField id="prop-radius" label="Radius" {...numberOf('border-radius', { min: 0, tokens: tokensFor(tokens, 'radius') })} />
        <ChoiceField id="prop-shadow" label="Shadow" {...field('box-shadow')} onChange={(v) => write('box-shadow', v === 'none' ? '' : v)} options={SHADOWS} />
        <NumberField id="prop-opacity" label="Opacity" {...numberOf('opacity', { min: 0, max: 100, scale: 100, unit: '%' })} />
      </details>
    </section>
  );
}

/** A link goes to a place inside the design (a #name address). Anything else is said here, before a change is sent. */
function LinkAddress({ id, value, disabled, onChange }: { id: string; value: FieldValue; disabled: boolean; onChange: (v: string) => void }) {
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <TextField id={id} label="Link address" value={value} disabled={disabled} placeholder="#page-name" onChange={(v) => {
        if (v !== '' && !/^#[^\s]{1,200}$/.test(v.trim())) return setProblem('Links may only point inside the design: type # and a name, such as #menu.');
        setProblem(null);
        onChange(v.trim());
      }} />
      {problem ? <p role="alert" className="text-xs text-warn">{problem}</p> : null}
    </div>
  );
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


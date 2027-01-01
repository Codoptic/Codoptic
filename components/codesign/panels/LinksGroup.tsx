'use client';

/**
 * Links and states for one selected element, made by hand: what a press does, and the state the element shows under.
 * Each change is one `props` op, the same one the agent writes, so undo works for both.
 */
import { useState } from 'react';
import type { Board, Design, DesignElement, DesignOp, Interaction } from '@/lib/codesign/types';
import { ACTION_CHOICES, EMPTY_DRAFT, added, boardChoices, describe, elementChoices, fromDraft, removed, whenFrom, type ActionChoice, type Draft } from '@/lib/codesign/panels/interactions';
import { CONTROL } from './fields';

export interface LinksGroupProps {
  design: Design;
  board: Board;
  element: DesignElement;
  disabled: boolean;
  apply: (ops: DesignOp[], label: string) => void;
}

export function LinksGroup({ design, board, element, disabled, apply }: LinksGroupProps) {
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [problem, setProblem] = useState<string | null>(null);
  const [whenState, setWhenState] = useState(element.when?.state ?? '');
  const [whenIs, setWhenIs] = useState(element.when?.is ?? '');
  const list: Interaction[] = element.interactions ?? [];
  const screens = boardChoices(design);
  const elements = elementChoices(board, element.id);
  const writeList = (next: Interaction[], label: string) => apply([{ op: 'props', board: board.id, id: element.id, set: { interactions: next } }], label);

  const add = () => {
    const made = fromDraft(draft, design, board, element.id);
    if (!made.ok) return setProblem(made.reason);
    setProblem(null);
    setDraft(EMPTY_DRAFT);
    writeList(added(list, made.interaction), 'Added a press');
  };
  const take = (index: number) => {
    setProblem(null);
    writeList(removed(list, index) ?? [], 'Removed a press');
  };
  const saveWhen = () => {
    const made = whenFrom(whenState, whenIs);
    if (!made.ok) return setProblem(made.reason);
    setProblem(null);
    apply([{ op: 'props', board: board.id, id: element.id, set: { when: made.when ?? undefined } }], made.when ? 'Changed when it shows' : 'Removed the state it shows under');
  };
  const setAction = (action: ActionChoice) => {
    setProblem(null);
    setDraft({ ...EMPTY_DRAFT, action });
  };

  return (
    <section aria-label="Links and states" className="space-y-2 border-t border-ink-800 pt-3">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-400">Links and states</h3>
      {list.length ? (
        <ul className="space-y-1">
          {list.map((item, index) => {
            const words = describe(item, design, board);
            return (
              <li key={index} className="flex min-w-0 items-center justify-between gap-2 rounded-md border border-ink-800 px-2 py-1">
                <span className="min-w-0 truncate text-ink-100" title={words}>When pressed: {words}</span>
                <button type="button" disabled={disabled} aria-label={`Remove: ${words}`} onClick={() => take(index)} className="min-h-9 shrink-0 rounded px-2 text-xs text-ink-300 hover:text-ink-100 disabled:opacity-50">Remove</button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-xs text-ink-400">Nothing happens when this is pressed.</p>
      )}

      <div className="grid gap-2">
        <label className="grid gap-1 text-xs text-ink-300">
          When pressed
          <select aria-label="When pressed" className={CONTROL} disabled={disabled} value={draft.action} onChange={(e) => setAction(e.target.value as ActionChoice)}>
            {ACTION_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
          </select>
        </label>
        {draft.action === 'go' ? (
          <label className="grid gap-1 text-xs text-ink-300">
            Screen
            <select aria-label="Screen" className={CONTROL} disabled={disabled} value={draft.board} onChange={(e) => setDraft({ ...draft, board: e.target.value })}>
              <option value="">Choose a screen</option>
              {screens.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </label>
        ) : null}
        {draft.action === 'show' || draft.action === 'hide' || draft.action === 'toggle' ? (
          <label className="grid gap-1 text-xs text-ink-300">
            Element
            <select aria-label="Element" className={CONTROL} disabled={disabled} value={draft.element} onChange={(e) => setDraft({ ...draft, element: e.target.value })}>
              <option value="">Choose an element</option>
              {elements.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
            </select>
          </label>
        ) : null}
        {draft.action === 'set' ? (
          <div className="grid grid-cols-2 gap-2">
            <label className="grid gap-1 text-xs text-ink-300">
              State
              <input aria-label="State" className={CONTROL} disabled={disabled} placeholder="tab" value={draft.state} onChange={(e) => setDraft({ ...draft, state: e.target.value })} />
            </label>
            <label className="grid gap-1 text-xs text-ink-300">
              Takes the value
              <input aria-label="Takes the value" className={CONTROL} disabled={disabled} placeholder="prices" value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} />
            </label>
          </div>
        ) : null}
        <button type="button" disabled={disabled} onClick={add} className="min-h-11 rounded-md border border-ink-700 px-3 text-sm text-ink-100 hover:border-ink-500 disabled:opacity-50">Add press</button>
      </div>

      <div className="grid gap-2 border-t border-ink-800 pt-2">
        <p className="text-xs text-ink-400">Show this only when a state has a value</p>
        <div className="grid grid-cols-2 gap-2">
          <input aria-label="Shows when state" className={CONTROL} disabled={disabled} placeholder="tab" value={whenState} onChange={(e) => setWhenState(e.target.value)} />
          <input aria-label="Shows when value" className={CONTROL} disabled={disabled} placeholder="prices" value={whenIs} onChange={(e) => setWhenIs(e.target.value)} />
        </div>
        <button type="button" disabled={disabled} onClick={saveWhen} className="min-h-11 rounded-md border border-ink-700 px-3 text-sm text-ink-100 hover:border-ink-500 disabled:opacity-50">Save when it shows</button>
      </div>
      {problem ? <p role="alert" className="text-xs text-warn">{problem}</p> : null}
    </section>
  );
}

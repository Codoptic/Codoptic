import { describe, expect, it } from 'vitest';
import { applyOps } from '@/lib/codesign/ops';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import type { Design, DesignElement, DesignOp, HistoryEntry } from '@/lib/codesign/types';
import { agoText, designBefore, goBackOps, groupHistory, whoOf } from './history';

/** Makes a history entry the way the server does: the change applied, with the operations that take it back. */
function record(design: Design, ops: DesignOp[], label: string, by: 'person' | 'agent', merge?: string): { design: Design; entry: HistoryEntry } {
  const out = applyOps(design, ops);
  if (!out.ok) throw new Error(out.detail);
  const revision = design.revision + 1;
  const next = { ...out.design, revision };
  return { design: next, entry: { revision, at: 1000 + revision, by, label, ops: out.applied, undo: out.undo, requestId: `r${revision}`, merge, touched: out.touched } };
}

function setup() {
  const d0 = buildSample(SAMPLES[1]!).design;
  const board = d0.boards[0]!;
  const el = board.root.children.find((c): c is DesignElement => 'tag' in c)!;
  const text = board.root.children.find((c): c is DesignElement => 'tag' in c && c.id !== el.id)!;
  const a = record(d0, [{ op: 'style', board: board.id, id: el.id, set: { gap: '20px' } }], 'Changed gap', 'person');
  const b = record(a.design, [{ op: 'title', title: 'Renamed' }], 'Renamed the design', 'agent');
  const c = record(b.design, [{ op: 'style', board: board.id, id: text.id, set: { gap: '4px' } }], 'Changed gap', 'person', 'drag:gap');
  const d = record(c.design, [{ op: 'style', board: board.id, id: text.id, set: { gap: '6px' } }], 'Changed gap', 'person', 'drag:gap');
  return { d0, entries: [a.entry, b.entry, c.entry, d.entry], latest: d.design, el, text, board };
}

describe('whoOf', () => {
  it('says you for a person and Codesign for the agent', () => {
    expect(whoOf('person')).toBe('You');
    expect(whoOf('agent')).toBe('Codesign');
  });
});

describe('groupHistory', () => {
  it('lists the newest step first, and joins a run of one gesture into one step', () => {
    const { entries } = setup();
    const steps = groupHistory(entries);
    // The first two changes are separate steps; the last two were one drag, so they are one step.
    expect(steps.map((s) => s.label)).toEqual(['Changed gap', 'Renamed the design', 'Changed gap']);
    const drag = steps[0]!;
    expect(drag.count).toBe(2);
    expect(drag.revisions).toEqual([entries[2]!.revision, entries[3]!.revision]);
    expect(drag.by).toBe('person');
    expect(steps[1]!.who).toBe('Codesign');
  });

  it('marks a step taken back, and lists the take-back as its own step', () => {
    const { entries, latest } = setup();
    const undo = applyOps(latest, entries[3]!.undo, { undo: true });
    expect(undo.ok).toBe(true);
    const undoEntry: HistoryEntry = { revision: 6, at: 2000, by: 'person', label: '', ops: [], undo: [], requestId: 'u', undoes: entries[2]!.revision };
    const steps = groupHistory([...entries, undoEntry]);
    expect(steps[0]!.label).toMatch(/^Took back/);
    const taken = steps.find((s) => s.revisions.includes(entries[2]!.revision));
    expect(taken?.undone).toBe(true);
  });
});

describe('designBefore', () => {
  it('gives the design as it was at an earlier revision, without changing the current one', () => {
    const { d0, entries, latest, el, board } = setup();
    const before = designBefore(latest, entries, 1);
    expect(before.ok).toBe(true);
    if (!before.ok) return;
    const gap = (d: Design) => {
      let g: string | undefined;
      const walk = (n: DesignElement) => {
        if (n.id === el.id) g = n.style.gap;
        for (const c of n.children) if ('tag' in c) walk(c);
      };
      walk(d.boards.find((b) => b.id === board.id)!.root);
      return g;
    };
    expect(gap(before.design)).toBe(gap(d0));
    expect(gap(latest)).toBe('20px');
    expect(before.design.title).toBe(d0.title);
  });

  it('gives the design as it is now for the latest revision', () => {
    const { entries, latest } = setup();
    const now = designBefore(latest, entries, latest.revision);
    expect(now.ok && now.design.boards).toEqual(latest.boards);
  });
});

describe('goBackOps', () => {
  it('goes back past a change made to an element that was later locked', () => {
    const { entries, latest, el, board } = setup();
    // Lock the element after the last change. Replaying the undo lists would rename it while it is locked and be refused; the difference is not.
    const locked = record(latest, [{ op: 'props', board: board.id, id: el.id, set: { locked: true } }], 'Locked it', 'person');
    const all = [...entries, locked.entry];
    const target = entries[0]!.revision;
    const plan = goBackOps(locked.design, all, target);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const restored = applyOps(locked.design, plan.ops);
    expect(restored.ok).toBe(true);
    const past = designBefore(locked.design, all, target);
    if (!restored.ok || !past.ok) return;
    expect(restored.design.boards[0]!.root).toEqual(past.design.boards[0]!.root);
  });

  it('says so when the design is already at that point', () => {
    const { entries, latest } = setup();
    expect(goBackOps(latest, entries, entries[entries.length - 1]!.revision).ok).toBe(false);
  });
});

describe('agoText', () => {
  it('says how long ago in plain words', () => {
    const now = 10_000_000_000;
    expect(agoText(now - 5_000, now)).toBe('just now');
    expect(agoText(now - 3 * 60_000 - 10, now)).toBe('3 min ago');
    expect(agoText(now - 2 * 3_600_000, now)).toBe('2 h ago');
  });
});

describe('groupHistory bursts', () => {
  it('joins small steps on the same element by the same person within a minute into one step', () => {
    const base = setup().entries;
    const burst = [1, 2, 3].map((n) => ({ ...base[0]!, revision: 99 + n, at: 1_000_000 + n * 5_000, merge: undefined, touched: ['el:heading'], label: 'Changed font size' }));
    const steps = groupHistory([{ ...base[0]!, revision: 99, at: 999_000, merge: undefined, touched: ['el:heading'] }, ...burst]);
    expect(steps.length).toBe(1);
    expect(steps[0]!.count).toBe(4);
  });

  it('keeps a step apart when it is on another element or a minute later', () => {
    const base = setup().entries;
    const a = { ...base[0]!, revision: 100, at: 1_000_000, merge: undefined, touched: ['el:heading'] };
    const b = { ...base[0]!, revision: 101, at: 1_000_100, merge: undefined, touched: ['el:other'] };
    const c = { ...base[0]!, revision: 102, at: 1_000_200 + 120_000, merge: undefined, touched: ['el:heading'] };
    expect(groupHistory([a, b, c]).length).toBe(3);
  });
});

describe('groupHistory returns', () => {
  it('keeps a go-back apart from the burst before it', () => {
    const base = setup().entries;
    const typing = { ...base[0]!, revision: 100, at: 1_000_000, merge: undefined, touched: ['el:heading'], label: 'Changed font size' };
    const back = { ...base[0]!, revision: 101, at: 1_000_500, merge: undefined, touched: ['el:heading'], label: 'Went back to Changed font size' };
    const steps = groupHistory([typing, back]);
    expect(steps.length).toBe(2);
    expect(steps[0]!.label).toMatch(/^Went back to/);
  });
});

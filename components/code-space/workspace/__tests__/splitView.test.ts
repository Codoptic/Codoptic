import { beforeEach, describe, expect, it } from 'vitest';
import {
  DIVIDER_PX,
  MIN_PANE_PX,
  SPLIT_STORAGE_KEY,
  activate,
  activeSessionIdOf,
  clampRatio,
  closePane,
  fitsTwo,
  followScreen,
  minRatio,
  openBeside,
  openBesideOn,
  sideFor,
  parseSplit,
  readSplit,
  reconcileSplit,
  ratioForKey,
  serializeSplit,
  slotOf,
  writeSplit,
  type SplitState,
} from '../splitView';

const both = (active: 'a' | 'b' = 'b', ratio = 0.5): SplitState => ({ slots: { a: 'one', b: 'two' }, ratio, active });

describe('openBeside', () => {
  it('puts the current conversation on the left and the new one on the right, and focuses the new one', () => {
    expect(openBeside(null, 'two', 'one')).toEqual({ slots: { a: 'one', b: 'two' }, ratio: 0.5, active: 'b' });
  });

  it('focuses a conversation that is already showing rather than showing it twice', () => {
    const split = both('b');
    expect(openBeside(split, 'one', 'two')).toEqual({ ...split, active: 'a' });
    expect(openBeside(split, 'two', 'two')).toEqual({ ...split, active: 'b' });
  });

  it('does not split a conversation beside itself', () => {
    expect(openBeside(null, 'one', 'one')).toEqual({ slots: { a: 'one', b: null }, ratio: 0.5, active: 'a' });
  });

  it('fills the empty pane of a split that has lost one', () => {
    const split = closePane(both('a'), 'b')!;
    expect(openBeside(split, 'three', 'one')).toEqual({ slots: { a: 'one', b: 'three' }, ratio: 0.5, active: 'b' });
  });

  it('replaces the pane that is not active when both are full, keeping the one being worked in', () => {
    expect(openBeside(both('b'), 'three', 'two')).toEqual({ slots: { a: 'three', b: 'two' }, ratio: 0.5, active: 'a' });
    expect(openBeside(both('a'), 'three', 'one')).toEqual({ slots: { a: 'one', b: 'three' }, ratio: 0.5, active: 'b' });
  });
});

describe('activate and closePane', () => {
  it('activates a filled slot only', () => {
    expect(activate(both('b'), 'a')?.active).toBe('a');
    const single = closePane(both('a'), 'b');
    expect(activate(single, 'b')).toBe(single);
  });

  it('closing one pane leaves the other exactly as it was', () => {
    const split = both('a', 0.4);
    expect(closePane(split, 'b')).toEqual({ slots: { a: 'one', b: null }, ratio: 0.4, active: 'a' });
  });

  it('closing the active pane makes the remaining one active', () => {
    expect(closePane(both('b'), 'b')?.active).toBe('a');
    expect(closePane(both('a'), 'a')?.active).toBe('b');
  });

  it('closing the last pane ends the split', () => {
    expect(closePane(closePane(both(), 'a'), 'b')).toBeNull();
    expect(closePane(null, 'a')).toBeNull();
  });

  it('keeps the slot of the survivor, so its panel is not remounted', () => {
    const left = closePane(both('a'), 'a')!;
    expect(slotOf(left, 'two')).toBe('b');
    expect(activeSessionIdOf(left)).toBe('two');
  });
});

describe('sizes and keyboard resize', () => {
  it('keeps both panes at the minimum width', () => {
    const width = 1000;
    const min = MIN_PANE_PX / (width - DIVIDER_PX);
    expect(minRatio(width)).toBeCloseTo(min);
    expect(clampRatio(0.01, width)).toBeCloseTo(min);
    expect(clampRatio(0.99, width)).toBeCloseTo(1 - min);
    expect(clampRatio(0.5, width) * (width - DIVIDER_PX)).toBeCloseTo((width - DIVIDER_PX) / 2);
    expect(clampRatio(0.5, width)).toBe(0.5);
  });

  it('gives an even split when the area is too narrow for two', () => {
    expect(clampRatio(0.2, 600)).toBe(0.5);
    expect(fitsTwo(600)).toBe(false);
    expect(fitsTwo(768)).toBe(true);
  });

  it('moves the divider with the arrow keys, Home and End, and ignores other keys', () => {
    const width = 1200;
    expect(ratioForKey(0.5, 'ArrowRight', width)).toBeCloseTo(0.52);
    expect(ratioForKey(0.5, 'ArrowLeft', width)).toBeCloseTo(0.48);
    expect(ratioForKey(0.5, 'Home', width)).toBeCloseTo(minRatio(width));
    expect(ratioForKey(0.5, 'End', width)).toBeCloseTo(1 - minRatio(width));
    expect(ratioForKey(0.5, 'a', width)).toBeNull();
  });

  it('does not move the divider past the minimum at the edge', () => {
    const width = 900;
    let ratio = 0.5;
    for (let i = 0; i < 100; i++) ratio = ratioForKey(ratio, 'ArrowLeft', width) ?? ratio;
    expect(ratio).toBeCloseTo(minRatio(width));
    expect((ratio * (width - DIVIDER_PX))).toBeGreaterThanOrEqual(MIN_PANE_PX - 1e-9);
  });
});

describe('reconcile after a deletion or archive', () => {
  it('closes a pane whose conversation no longer exists, with no error', () => {
    expect(reconcileSplit(both('a'), new Set(['one']))).toEqual({ slots: { a: 'one', b: null }, ratio: 0.5, active: 'a' });
  });

  it('moves the active pane to the survivor when the active one is gone', () => {
    expect(reconcileSplit(both('b'), new Set(['one']))?.active).toBe('a');
  });

  it('ends the split when both conversations are gone', () => {
    expect(reconcileSplit(both(), new Set())).toBeNull();
  });

  it('returns the same object when nothing changed', () => {
    const split = both();
    expect(reconcileSplit(split, new Set(['one', 'two']))).toBe(split);
  });
});

describe('storage', () => {
  beforeEach(() => window.localStorage.clear());

  it('round-trips a full split with its sizes and active pane', () => {
    const split = both('a', 0.63);
    writeSplit(split);
    expect(window.localStorage.getItem(SPLIT_STORAGE_KEY)).toBe(serializeSplit(split));
    expect(readSplit()).toEqual(split);
  });

  it('saves nothing for a single pane, and removes an old saved split', () => {
    writeSplit(both());
    writeSplit(closePane(both(), 'b'));
    expect(window.localStorage.getItem(SPLIT_STORAGE_KEY)).toBeNull();
  });

  it('treats malformed or odd saved values as no split', () => {
    expect(parseSplit('not json')).toBeNull();
    expect(parseSplit(JSON.stringify({ a: 'x', b: 'x' }))).toBeNull();
    expect(parseSplit(JSON.stringify({ a: 'x' }))).toBeNull();
    expect(parseSplit(null)).toBeNull();
  });

  it('keeps a saved size inside the usable range', () => {
    expect(parseSplit(JSON.stringify({ a: 'x', b: 'y', ratio: 5, active: 'a' }))?.ratio).toBe(0.9);
    expect(parseSplit(JSON.stringify({ a: 'x', b: 'y', ratio: 'wide' }))?.ratio).toBe(0.5);
  });
});

describe('followScreen: the split and the conversation on screen agree', () => {
  const live = (...ids: string[]) => new Set(ids);

  it('focuses a conversation already in a pane instead of showing it twice', () => {
    const result = followScreen(both('b'), 'one', live('one', 'two'));
    expect(result.activeSessionId).toBe('one');
    expect(result.split?.active).toBe('a');
    expect(result.split?.slots).toEqual({ a: 'one', b: 'two' });
  });

  it('a conversation chosen elsewhere takes the place of the active pane, and the other pane stays', () => {
    const result = followScreen(both('b'), 'three', live('one', 'two', 'three'));
    expect(result.split?.slots).toEqual({ a: 'one', b: 'three' });
    expect(result.activeSessionId).toBe('three');
  });

  it('a deleted conversation closes its pane and the other one comes on screen, with no error', () => {
    const result = followScreen(both('b'), 'two', live('one'));
    expect(result.split).toEqual({ slots: { a: 'one', b: null }, ratio: 0.5, active: 'a' });
    expect(result.activeSessionId).toBe('one');
  });

  it('an archived conversation closes its pane the same way', () => {
    const result = followScreen(both('a'), 'one', live('two'));
    expect(result.activeSessionId).toBe('two');
    expect(result.split?.slots).toEqual({ a: null, b: 'two' });
  });

  it('keeps the other pane untouched when the inactive one is deleted', () => {
    const split = both('a', 0.3);
    const result = followScreen(split, 'one', live('one'));
    expect(result.split).toEqual({ slots: { a: 'one', b: null }, ratio: 0.3, active: 'a' });
    expect(result.activeSessionId).toBe('one');
  });

  it('with no split, the conversation on screen is left alone', () => {
    expect(followScreen(null, 'one', live('one'))).toEqual({ split: null, activeSessionId: 'one' });
  });

  it('ends the split when nothing in it is left', () => {
    expect(followScreen(both('a'), 'one', live())).toEqual({ split: null, activeSessionId: 'one' });
  });
});

describe('dropping a conversation on a side', () => {
  it('reads the half of the area the pointer is over', () => {
    expect(sideFor(100, 1000)).toBe('left');
    expect(sideFor(600, 1000)).toBe('right');
  });

  it('a drop on the right opens it beside the one in view, on the right', () => {
    expect(openBesideOn(null, 'two', 'one', 'right')).toEqual({ slots: { a: 'one', b: 'two' }, ratio: 0.5, active: 'b' });
  });

  it('a drop on the left puts it on the left, with the one in view moved right', () => {
    expect(openBesideOn(null, 'two', 'one', 'left')).toEqual({ slots: { a: 'two', b: 'one' }, ratio: 0.5, active: 'a' });
  });

  it('a conversation already in a pane is focused, wherever it is dropped', () => {
    expect(openBesideOn(both('b'), 'one', 'two', 'left')).toEqual({ ...both('b'), active: 'a' });
  });
});

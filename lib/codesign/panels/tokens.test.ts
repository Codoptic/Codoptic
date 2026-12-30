import { describe, expect, it } from 'vitest';
import { applyOps } from '@/lib/codesign/ops';
import { buildSample } from '@/lib/codesign/samples/build';
import { SAMPLES } from '@/lib/codesign/samples';
import type { Design, DesignElement, DesignOp, Token } from '@/lib/codesign/types';
import { groupTokens, newToken, removeTokenOps, renameTokenOps, replaceVar, usageOf } from './tokens';

function landing(): Design {
  return buildSample(SAMPLES[1]!).design;
}

function allStyles(d: Design): string[] {
  const out: string[] = [];
  const walk = (el: DesignElement) => {
    Object.values(el.style).forEach((v) => out.push(v));
    el.children.forEach((c) => 'tag' in c && walk(c));
  };
  d.boards.forEach((b) => walk(b.root));
  d.components.forEach((c) => walk(c.root));
  return out;
}

describe('replaceVar', () => {
  it('replaces the whole token reference and nothing that only starts the same way', () => {
    expect(replaceVar('var(--colour-ink) 1px solid', 'colour-ink', 'var(--colour-text)')).toBe('var(--colour-text) 1px solid');
    expect(replaceVar('var(--colour-ink-2)', 'colour-ink', 'var(--colour-text)')).toBe('var(--colour-ink-2)');
  });
});

describe('groupTokens', () => {
  it('groups tokens in a fixed order of kind and leaves out empty groups', () => {
    const tokens: Token[] = [
      { name: 'space-3', value: '12px', kind: 'space' },
      { name: 'colour-ink', value: '#111', kind: 'colour' },
      { name: 'colour-paper', value: '#fff', kind: 'colour' },
    ];
    const groups = groupTokens(tokens);
    expect(groups.map((g) => g.label)).toEqual(['Colours', 'Spacing']);
    expect(groups[0]!.tokens.map((t) => t.name)).toEqual(['colour-ink', 'colour-paper']);
  });
});

describe('usageOf', () => {
  it('counts the elements that use a token, across boards and components', () => {
    const d = landing();
    const used = usageOf(d, 'colour-accent');
    expect(used.elements).toBeGreaterThan(0);
    expect(usageOf(d, 'no-such-token').elements).toBe(0);
  });
});

describe('renameTokenOps', () => {
  it('renames a token and every use of it in one change, so the design still reads the same', () => {
    const d = landing();
    const outcome = renameTokenOps(d, 'colour-accent', 'colour-action');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const applied = applyOps(d, outcome.ops);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.design.tokens.some((t) => t.name === 'colour-accent')).toBe(false);
    expect(applied.design.tokens.some((t) => t.name === 'colour-action')).toBe(true);
    expect(allStyles(applied.design).some((v) => v.includes('var(--colour-accent)'))).toBe(false);
    expect(allStyles(applied.design).some((v) => v.includes('var(--colour-action)'))).toBe(true);
  });

  it('refuses a name that is taken or not valid, with a sentence the person can read', () => {
    const d = landing();
    const taken = renameTokenOps(d, 'colour-accent', 'colour-paper');
    expect(taken.ok).toBe(false);
    if (!taken.ok) expect(taken.detail).toMatch(/already/);
    const bad = renameTokenOps(d, 'colour-accent', 'Accent Colour');
    expect(bad.ok).toBe(false);
  });
});

describe('removeTokenOps', () => {
  it('removes an unused token in one step', () => {
    const d = landing();
    const extra: Token = { name: 'space-unused', value: '4px', kind: 'space' };
    const withExtra = { ...d, tokens: [...d.tokens, extra] };
    const outcome = removeTokenOps(withExtra, 'space-unused');
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.ops).toEqual([{ op: 'token.remove', name: 'space-unused' }]);
  });

  it('asks for a replacement when the token is in use, and replaces every use in the same change', () => {
    const d = landing();
    const refused = removeTokenOps(d, 'colour-accent');
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.needsReplacement).toBe(true);
    const outcome = removeTokenOps(d, 'colour-accent', 'colour-paper');
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const applied = applyOps(d, outcome.ops);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(applied.design.tokens.some((t) => t.name === 'colour-accent')).toBe(false);
    expect(allStyles(applied.design).some((v) => v.includes('var(--colour-accent)'))).toBe(false);
  });

  it('can detach every use to the token value instead of naming another token', () => {
    const d = landing();
    const accent = d.tokens.find((t) => t.name === 'colour-accent')!;
    const outcome = removeTokenOps(d, 'colour-accent', { value: accent.value });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const applied = applyOps(d, outcome.ops);
    expect(applied.ok).toBe(true);
    if (applied.ok) expect(allStyles(applied.design).some((v) => v.includes('var(--colour-accent)'))).toBe(false);
  });
});

describe('newToken', () => {
  it('makes a token of the kind with a name nobody uses yet and a sensible starting value', () => {
    const d = landing();
    const t = newToken(d, 'space');
    expect(t.kind).toBe('space');
    expect(d.tokens.some((x) => x.name === t.name)).toBe(false);
    const again = newToken({ ...d, tokens: [...d.tokens, t] }, 'space');
    expect(again.name).not.toBe(t.name);
  });
});

export type { DesignOp };

describe('removing a token in use', () => {
  it('keeps every place looking the same when it is detached to its value, and undo brings the token and its uses back', () => {
    const d = landing();
    const accent = d.tokens.find((t) => t.name === 'colour-accent')!;
    const before = allStyles(d);
    const outcome = removeTokenOps(d, 'colour-accent', { value: accent.value });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const applied = applyOps(d, outcome.ops);
    expect(applied.ok).toBe(true);
    if (!applied.ok) return;
    expect(allStyles(applied.design)).toEqual(before.map((v) => replaceVar(v, 'colour-accent', accent.value)));
    const back = applyOps(applied.design, applied.undo, { undo: true });
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    expect(back.design.tokens.find((t) => t.name === 'colour-accent')).toEqual(accent);
    expect(allStyles(back.design)).toEqual(before);
  });
});

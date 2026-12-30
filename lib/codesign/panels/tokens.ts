/**
 * Design tokens as one list: grouping, usage, rename, removal with a replacement, and a new token. Pure. Every change is one
 * list of operations, so a rename or a removal is one step in History and never leaves a use pointing at nothing.
 */
import { applyOps } from '@/lib/codesign/ops';
import type { Design, DesignElement, DesignOp, Token } from '@/lib/codesign/types';

/** The same rule the operations use for a token name. */
export const TOKEN_NAME = /^[a-z][a-z0-9-]{0,60}$/;

const KIND_ORDER: Array<{ kind: Token['kind']; label: string }> = [
  { kind: 'colour', label: 'Colours' },
  { kind: 'font', label: 'Fonts' },
  { kind: 'size', label: 'Sizes' },
  { kind: 'space', label: 'Spacing' },
  { kind: 'radius', label: 'Corners' },
  { kind: 'shadow', label: 'Shadows' },
  { kind: 'other', label: 'Other' },
];

export function groupTokens(tokens: Token[]): Array<{ kind: Token['kind']; label: string; tokens: Token[] }> {
  return KIND_ORDER.map((g) => ({ ...g, tokens: tokens.filter((t) => t.kind === g.kind) })).filter((g) => g.tokens.length > 0);
}

/** Replaces `var(--name)` exactly, with `replacement` as the full CSS text, never a longer name that starts the same way. */
export function replaceVar(value: string, name: string, replacement: string): string {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return value.replace(new RegExp(`var\\(--${escaped}\\)`, 'g'), replacement);
}

const usesVar = (value: string, name: string) => replaceVar(value, name, '\u0000') !== value;

/** Where a token is used: elements in boards and components, and the tweaks that control it. */
export function usageOf(design: Design, name: string): { elements: number; boards: string[]; tweaks: number } {
  let elements = 0;
  const boards = new Set<string>();
  const count = (root: DesignElement, where: (el: DesignElement) => void) => {
    const walk = (el: DesignElement) => {
      if (Object.values(el.style).some((v) => usesVar(v, name))) where(el);
      el.children.forEach((c) => 'tag' in c && walk(c));
    };
    walk(root);
  };
  for (const b of design.boards) count(b.root, () => { elements += 1; boards.add(b.name); });
  for (const c of design.components) count(c.root, () => { elements += 1; });
  const tweaks = design.tweaks.filter((t) => 'token' in t && t.token === name).length;
  return { elements, boards: [...boards], tweaks };
}

/** Changes every use of a token name in boards and components to another value, as operations. Tweaks are returned separately. */
function replaceUses(design: Design, name: string, to: string): DesignOp[] {
  const ops: DesignOp[] = [];
  for (const b of design.boards) {
    const walk = (el: DesignElement) => {
      const set: Record<string, string> = {};
      for (const [prop, value] of Object.entries(el.style)) if (usesVar(value, name)) set[prop] = replaceVar(value, name, to);
      if (Object.keys(set).length) ops.push({ op: 'style', board: b.id, id: el.id, set });
      el.children.forEach((c) => 'tag' in c && walk(c));
    };
    walk(b.root);
  }
  design.components.forEach((c, index) => {
    let changed = false;
    const copy = (el: DesignElement): DesignElement => {
      const style = Object.fromEntries(Object.entries(el.style).map(([p, v]) => {
        if (usesVar(v, name)) changed = true;
        return [p, replaceVar(v, name, to)];
      }));
      return { ...el, style, children: el.children.map((ch) => ('tag' in ch ? copy(ch) : ch)) };
    };
    const root = copy(c.root);
    if (changed) ops.push({ op: 'component.put', component: { ...c, root }, index });
  });
  return ops;
}

export type RenameOutcome = { ok: true; ops: DesignOp[] } | { ok: false; detail: string };

/** Renames a token: the new name is put in its place, every use follows, the old name goes. One change. */
export function renameTokenOps(design: Design, from: string, to: string): RenameOutcome {
  const token = design.tokens.find((t) => t.name === from);
  if (!token) return { ok: false, detail: `There is no token called ${from}.` };
  if (!TOKEN_NAME.test(to)) return { ok: false, detail: `"${to}" is not a valid name. Use lower-case letters, digits and dashes, starting with a letter.` };
  if (to !== from && design.tokens.some((t) => t.name === to)) return { ok: false, detail: `A token called ${to} already exists.` };
  if (to === from) return { ok: false, detail: 'The new name is the same as the old one.' };
  const index = design.tokens.findIndex((t) => t.name === from);
  const ops: DesignOp[] = [
    { op: 'token.put', token: { ...token, name: to }, index },
    ...replaceUses(design, from, `var(--${to})`),
    ...design.tweaks.filter((t) => 'token' in t && t.token === from).map((t) => ({ op: 'tweak.put' as const, tweak: { ...t, token: to } as typeof t })),
    { op: 'token.remove', name: from },
  ];
  return { ok: true, ops };
}

export type RemoveOutcome = { ok: true; ops: DesignOp[] } | { ok: false; needsReplacement: true; detail: string } | { ok: false; needsReplacement: false; detail: string };

/**
 * Removes a token. In use, it needs a replacement: another token's name, or a plain value (`{ value }`), and every use
 * changes to it in the same step. Tweaks that control it are removed with it.
 */
export function removeTokenOps(design: Design, name: string, replacement?: string | { value: string }): RemoveOutcome {
  if (!design.tokens.some((t) => t.name === name)) return { ok: false, needsReplacement: false, detail: `There is no token called ${name}.` };
  const used = usageOf(design, name);
  if (used.elements === 0 && used.tweaks === 0) {
    return { ok: true, ops: [{ op: 'token.remove', name }] };
  }
  if (replacement === undefined) {
    return { ok: false, needsReplacement: true, detail: `${name} is used in ${used.elements} ${used.elements === 1 ? 'place' : 'places'}. Choose what replaces it.` };
  }
  const to = typeof replacement === 'string' ? `var(--${replacement})` : replacement.value;
  if (typeof replacement === 'string' && !design.tokens.some((t) => t.name === replacement)) {
    return { ok: false, needsReplacement: false, detail: `There is no token called ${replacement}.` };
  }
  const ops: DesignOp[] = [
    ...replaceUses(design, name, to),
    ...design.tweaks.filter((t) => 'token' in t && t.token === name).map((t) => ({ op: 'tweak.remove' as const, id: t.id })),
    { op: 'token.remove', name },
  ];
  // Check the whole change against the design before offering it, so a refusal is named here, not after a click.
  const check = applyOps(design, ops);
  if (!check.ok) return { ok: false, needsReplacement: false, detail: check.detail };
  return { ok: true, ops };
}

const STARTS: Record<Token['kind'], { prefix: string; value: string }> = {
  colour: { prefix: 'colour', value: '#1d4ed8' },
  font: { prefix: 'font', value: 'system-ui, sans-serif' },
  size: { prefix: 'size', value: '16px' },
  space: { prefix: 'space', value: '8px' },
  radius: { prefix: 'radius', value: '8px' },
  shadow: { prefix: 'shadow', value: '0 4px 12px rgba(0, 0, 0, 0.16)' },
  other: { prefix: 'token', value: '0' },
};

/** A new token of a kind, named with the next free number for it. */
export function newToken(design: Design, kind: Token['kind']): Token {
  const { prefix, value } = STARTS[kind];
  let n = design.tokens.filter((t) => t.kind === kind).length + 1;
  while (design.tokens.some((t) => t.name === `${prefix}-${n}`)) n += 1;
  return { name: `${prefix}-${n}`, value, kind };
}

import { describe, expect, it } from 'vitest';
import type { DesignElement, DesignNode } from '../../types';
import { LAYOUTS } from '../catalogue';
import { fillLayout } from '../fill';
import { THEMES } from '../themes';
import { sampleContent, SCENARIOS, type Variant } from './samples';

/** Every text leaf in a built board, in order. */
function leaves(node: DesignNode, out: string[] = []): string[] {
  // A headline ties its last two words with a no-break space. It is the same words, so it is read as a plain space here.
  if ('text' in node) out.push(node.text.replace(/\u00a0/g, ' '));
  else for (const child of node.children) leaves(child, out);
  return out;
}

const VARIANTS: Variant[] = ['short', 'typical', 'limit'];

describe('samples are whole and reach the board unchanged', () => {
  it('fills every layout at every length, and each sample string appears verbatim', () => {
    const problems: string[] = [];
    let checked = 0;
    for (const layout of LAYOUTS) {
      for (const size of layout.sizes) {
        for (const variant of VARIANTS) {
          for (const withOptional of [true, false]) {
            const content = sampleContent(layout, variant, withOptional);
            const result = fillLayout(layout.id, { theme: THEMES[0]!.id, size, content });
            if (!result.ok) {
              problems.push(`${layout.id} ${size} ${variant} ${withOptional ? 'all' : 'required'}: ${result.errors.join('; ')}`);
              continue;
            }
            checked += 1;
            const shown = new Set(leaves(result.root as DesignElement));
            for (const [key, value] of Object.entries(content)) {
              // A choice field picks a drawing or a style; it is never printed, so it is not checked as words.
              if (layout.slots.some((s) => s.name === key && s.kind === 'text' && s.choices)) continue;
              const given: string[] = [];
              if (typeof value === 'string') given.push(value);
              else if (Array.isArray(value)) {
                for (const item of value) {
                  if (typeof item === 'string') given.push(item);
                  else if (item && typeof item === 'object' && 'value' in item) given.push(String(item.value), String((item as unknown as { label: string }).label));
                  else if (Array.isArray(item)) given.push(...item.map(String));
                }
              } else if (value && typeof value === 'object' && 'value' in value) {
                given.push(String((value as { value: string }).value), String((value as unknown as { label: string }).label));
              }
              for (const text of given) {
                if (!shown.has(text)) problems.push(`${layout.id} ${size} ${variant}: "${key}" was changed or cut: "${text.slice(0, 60)}"`);
              }
            }
          }
        }
      }
    }
    expect(problems.slice(0, 20)).toEqual([]);
    expect(checked).toBeGreaterThan(300);
  });

  it('never ends a sample in the middle of a thought', () => {
    const bad: string[] = [];
    for (const layout of LAYOUTS) {
      for (const scenario of SCENARIOS) {
        const content = sampleContent(layout, 'limit', true, false, scenario);
        for (const [key, value] of Object.entries(content)) {
          const texts = typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
          for (const t of texts) if (/[,;:]$| (and|or|the|a|of|with|to)$/.test(t)) bad.push(`${layout.id} ${scenario} ${key}: "${t}"`);
        }
      }
    }
    expect(bad.slice(0, 10)).toEqual([]);
  });

  it('uses four or more invented worlds across the catalogue', () => {
    const used = new Set(LAYOUTS.map((l) => sampleContent(l, 'typical', true, false)).map((c) => JSON.stringify(c).slice(0, 40)));
    expect(used.size).toBeGreaterThan(20);
  });
});

import { describe, expect, it } from 'vitest';
import { LAYOUTS, findLayout } from '../catalogue';
import { choose, type BriefFacts } from '../choose';
import { fillLayout } from '../fill';
import { themeById } from '../themes';
import { TOOL_DESCRIPTION } from '../tool';
import { sampleContent } from './samples';

const FACT_SETS: BriefFacts[] = [
  { kind: 'deck', slides: 8, title: 'Sensors for growers' },
  { kind: 'deck', slides: 12, title: 'Trial results', hasPictures: true, hasNumbers: true, hasChart: true, hasTable: true, hasSteps: true, hasQuote: true, hasPeople: true },
  { kind: 'deck', slides: 4, title: 'Short', dark: true, mood: 'bold' },
  { kind: 'deck', slides: 20, title: 'Long one', hasNumbers: true, hasChart: true, hasTable: true },
  { kind: 'deck', slides: 6, title: 'Plain', mood: 'serious', dark: false },
];

describe('choose: decks', () => {
  for (const facts of FACT_SETS) {
    const label = `${facts.slides} slides, ${facts.title}`;
    it(`never repeats a layout back to back (${label})`, () => {
      const { steps } = choose(facts);
      for (let i = 1; i < steps.length; i++) expect(steps[i]!.layout).not.toBe(steps[i - 1]!.layout);
    });

    it(`never shows two boards in a row on the same background (${label})`, () => {
      const { steps } = choose(facts);
      const grounds = steps.map((s) => findLayout(s.layout)!.ground);
      for (let i = 1; i < grounds.length; i++) expect(grounds[i], `${steps[i]!.layout} after ${steps[i - 1]!.layout}`).not.toBe(grounds[i - 1]);
    });

    it(`opens on a cover and closes on the ask (${label})`, () => {
      const { steps } = choose(facts);
      expect(steps[0]!.layout.startsWith('slide-cover')).toBe(true);
      expect(steps[steps.length - 1]!.layout).toBe('slide-closing-action');
      expect(steps.length).toBe(Math.min(20, Math.max(4, facts.slides ?? 8)));
    });

    it(`alternates dense and open slides after the cover (${label})`, () => {
      const { steps } = choose(facts);
      const middle = steps.slice(1, -1).map((s) => findLayout(s.layout)!.density);
      for (let i = 1; i < middle.length; i++) expect(middle[i]).not.toBe(middle[i - 1]);
    });

    it(`uses only sizes each layout supports, and a theme that exists (${label})`, () => {
      const choice = choose(facts);
      expect(themeById(choice.theme)).toBeDefined();
      for (const s of choice.steps) expect(findLayout(s.layout)!.sizes).toContain(s.size);
    });

    it(`fills every step with its sample content (${label})`, () => {
      const choice = choose(facts);
      for (const s of choice.steps) {
        const result = fillLayout(s.layout, { theme: choice.theme, size: s.size, content: sampleContent(findLayout(s.layout)!, 'typical', true, true) });
        expect(result.ok, `${s.layout}: ${result.ok ? '' : result.errors.join('; ')}`).toBe(true);
      }
    });
  }

  it('is deterministic for the same facts', () => {
    expect(choose(FACT_SETS[1]!)).toEqual(choose(FACT_SETS[1]!));
  });

  it('honours a dark preference', () => {
    expect(themeById(choose(FACT_SETS[2]!).theme)!.mode).toBe('dark');
  });

  it('uses a picture cover only when there are pictures', () => {
    expect(choose({ kind: 'deck', slides: 6, title: 'x' }).steps[0]!.layout).not.toBe('slide-cover-split');
    expect(choose({ kind: 'deck', slides: 6, title: 'x', hasPictures: true }).steps[0]!.layout).toBe('slide-cover-split');
  });
});

describe('choose: single boards', () => {
  const kinds: BriefFacts[] = [
    { kind: 'report', hasNumbers: true, hasChart: true, hasTable: true },
    { kind: 'report', hasNumbers: true },
    { kind: 'poster', hasQuote: true },
    { kind: 'poster', hasNumbers: true },
    { kind: 'poster', hasSteps: true },
    { kind: 'social', hasQuote: true },
    { kind: 'social', hasNumbers: true },
    { kind: 'phone', hasPictures: true, hasNumbers: true },
    { kind: 'phone', hasSteps: true },
    { kind: 'web', hasNumbers: true },
    { kind: 'dashboard', hasChart: true },
    { kind: 'price', twoSections: true },
    { kind: 'certificate', mood: 'bold' },
  ];
  for (const facts of kinds) {
    it(`${facts.kind} chooses a layout of its family that fills`, () => {
      const choice = choose(facts);
      expect(choice.steps).toHaveLength(1);
      const layout = findLayout(choice.steps[0]!.layout)!;
      expect(layout.family === facts.kind || (facts.kind === 'web' && layout.family === 'web')).toBe(true);
      expect(layout.sizes).toContain(choice.steps[0]!.size);
      const result = fillLayout(layout.id, { theme: choice.theme, size: choice.steps[0]!.size, content: sampleContent(layout, 'typical', true, true) });
      expect(result.ok, result.ok ? '' : result.errors.join('; ')).toBe(true);
    });
  }
});

describe('every layout the chooser can name', () => {
  // Layouts are renamed and dropped as families are redrawn; a name left behind here gave a brief no layout at all.
  const flags = ['hasPictures', 'hasNumbers', 'hasSteps', 'hasQuote', 'hasChart', 'hasTable', 'twoSections'] as const;
  it.each(['deck', 'report', 'poster', 'social', 'phone', 'web', 'dashboard', 'price', 'certificate'] as const)('exists for a %s, whatever the brief holds', (kind) => {
    for (let bits = 0; bits < 2 ** flags.length; bits += 1) {
      const facts = { kind, ...Object.fromEntries(flags.map((flag, i) => [flag, Boolean(bits & (1 << i))])) } as Parameters<typeof choose>[0];
      for (const step of choose(facts).steps) expect(LAYOUTS.find((l) => l.id === step.layout)?.sizes, step.layout).toContain(step.size);
    }
  });
});

describe('the tool description', () => {
  it('stays inside the budget (about 900 tokens)', () => {
    expect(TOOL_DESCRIPTION.length).toBeLessThanOrEqual(3000);
  });

  it('lists every layout id once', () => {
    const ids = TOOL_DESCRIPTION.split('\n').map((line) => line.split(':')[0]);
    for (const l of LAYOUTS) expect(ids.filter((id) => id === l.id).length, l.id).toBe(1);
  });
});

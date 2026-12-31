import { describe, expect, it } from 'vitest';
import { completeCast } from '../cast';
import { RECORDED } from './recorded';

const shotsOf = (name: string) => RECORDED.find((r) => r.name === name)!.shots.map((s) => ({ picture: s.picture, line: s.line, references: [] as string[] }));

describe('completeCast on the recorded lighthouse plan (plan-2)', () => {
  const result = completeCast(shotsOf('plan-2'), []);
  const find = (word: string) => result.references.find((r) => r.name.toLowerCase().includes(word) || r.look.toLowerCase().includes(word));

  it('makes the cat a reference, named with the name the story gives it and the look from its first picture', () => {
    const cat = find('cat');
    expect(cat).toBeDefined();
    expect(cat!.name).toBe('Barnaby the cat');
    expect(cat!.look).toMatch(/ginger cat/);
  });

  it('makes the captain a reference, whose look is the fisherman the picture shows', () => {
    const captain = find('captain');
    expect(captain).toBeDefined();
    expect(captain!.look).toMatch(/fisherman/);
  });

  it('makes the boat a reference', () => {
    const boat = find('boat');
    expect(boat).toBeDefined();
    expect(boat!.look).toMatch(/fishing boat/);
  });

  it('names the references in each shot that uses them, and no shot without one', () => {
    const cat = result.references.find((r) => r.name === 'Barnaby the cat')!;
    const boat = result.references.find((r) => r.look.includes('fishing boat'))!;
    expect(result.shotRefs[0]).toContain(cat.id);
    expect(result.shotRefs[2]).toContain(boat.id);
    expect(result.shotRefs[1]).not.toContain(boat.id);
  });

  it('keeps the cast short: no more than six references are added by code', () => {
    expect(result.references.length).toBeLessThanOrEqual(6);
    expect(result.asks).toEqual([]);
  });
});

describe('completeCast on the recorded bakery plan (plan-1)', () => {
  it('adds no reference for bread, dough or the morning, which are not cast members', () => {
    const r = completeCast(shotsOf('plan-1'), []);
    const names = r.references.map((x) => x.name.toLowerCase()).join(' ');
    expect(names).not.toMatch(/bread|dough|sourdough|morning|fresh/);
  });
});

describe('completeCast with the references the model did give', () => {
  it('does not add a second reference for a cat the model already named', () => {
    const r = completeCast(shotsOf('plan-2'), [{ id: 'barnaby', name: 'Barnaby', kind: 'person', look: 'ginger cat, green eyes' }]);
    expect(r.references.filter((x) => /cat/i.test(x.name + x.look))).toHaveLength(1);
    expect(r.shotRefs[0]).toContain('barnaby');
  });

  it('asks one short question for a repeated thing it cannot describe, because no picture gives it a look', () => {
    const r = completeCast([{ picture: '', line: 'The dog ran.', references: [] }, { picture: '', line: 'The dog slept.', references: [] }], []);
    expect(r.asks).toEqual(['What does the dog look like?']);
  });
});

// @vitest-environment node
/** Shapes a free model really sent on 31 December 2026: a document as nearly valid text, and a recipe one level too deep. */
import { describe, expect, it } from 'vitest';
import { echoes, forgiveDocument, repairJson, textFault } from '../forgiving';
import { modelFromCall } from '../tool';

describe('a document sent as text', () => {
  it('closes a bracket that was skipped, drops one too many and a comma before a closer, and changes no word', () => {
    expect(JSON.parse(repairJson('{"pages":[{"rows":[["a","b"],["c, } d","e"]}]}')!)).toEqual({ pages: [{ rows: [['a', 'b'], ['c, } d', 'e']] }] });
    expect(JSON.parse(repairJson('{"a":[1,2]],"b":3}}')!)).toEqual({ a: [1, 2], b: 3 });
    // A section that was never closed before the next one starts.
    expect(JSON.parse(repairJson('{"sections":[{"heading":"Costs","table":{"rows":[["Beds"]]}, {"heading":"Next"}]}')!)).toEqual({ sections: [{ heading: 'Costs', table: { rows: [['Beds']] } }, { heading: 'Next' }] });
    expect(JSON.parse(repairJson('{"a":[1,2,],"b":"two\nlines",}')!)).toEqual({ a: [1, 2], b: 'two\nlines' });
    expect(repairJson('{"a":"the end is miss')).toBeUndefined();
  });

  it('reads the repaired document through the call', () => {
    const out = modelFromCall({ document: '{"kind":"report","title":"Garden","pages":[{"title":"Why now","blocks":[{"type":"text","text":"40 families wait."}]]}' });
    expect(out).toMatchObject({ ok: true, value: { title: 'Garden', pages: [{ title: 'Why now' }] } });
  });

  it('says where the text is broken when it cannot be read', () => {
    const out = modelFromCall({ document: '{"kind":"report","title":"Garden" "pages":[]}' });
    expect(out.ok).toBe(false);
    expect(!out.ok && out.errors[0]).toMatch(/not valid JSON.*Garden.*Send it as an object/);
    expect(textFault('{"title":"cut off her')).toMatch(/stops in the middle/);
    expect(textFault({ kind: 'report' })).toBeUndefined();
  });
});

describe('a recipe one level too deep', () => {
  const brief = { title: 'Ellery Street Community Garden', summary: 'Where the garden stands.', facts: [{ label: 'Waiting', value: '40 families' }, { label: 'Rain tank', value: 'Funded' }, { label: 'Grant closes', value: '12 March' }], sections: [{ heading: 'Current status', paragraphs: ['The rain tank is funded.'] }], ask: 'Send the grant form by 12 March.' };

  it('reads { recipe: { brief: { ... } } } as the brief recipe, under the document title', () => {
    const out = modelFromCall({ document: { kind: 'report', title: 'Garden brief', recipe: { brief } } });
    expect(out).toMatchObject({ ok: true, value: { form: 'brief', title: 'Garden brief' } });
    expect(JSON.stringify(out)).toContain('The rain tank is funded.');
  });

  it('reads a letter the same way', () => {
    const out = modelFromCall({ document: { kind: 'report', recipe: { letter: { subject: 'Garden grant', to: 'Grants Team', date: '4 January 2027', paragraphs: ['We ask for $10,000.'], signature: 'Invented Person' } } } });
    expect(out).toMatchObject({ ok: true, value: { form: 'letter', letter: { signer: 'Invented Person' } } });
  });

  it('reads a brief sent as its fields, with no recipe named, as a brief, and keeps its facts, ask and contact', () => {
    // Twice in live trials (31 Dec 2026) this was drawn as a report: the facts the person asked for were gone, and nothing said so.
    const fields = { summary: 'Key facts for the garden.', facts: [{ label: 'Waiting list', value: '40 families' }, { label: 'Rain tank', value: 'Funded' }, { label: 'Grant deadline', value: '12 March' }], sections: [{ heading: 'Next step', paragraphs: ['Send the grant form.'] }], ask: 'Approve the grant form.', contact: 'Garden Committee' };
    for (const document of [{ kind: 'report', title: 'Garden brief', recipe: fields }, { kind: 'report', title: 'Garden brief', ...fields }]) {
      const out = modelFromCall({ document });
      const text = JSON.stringify(out);
      for (const words of ['40 families', 'Funded', '12 March', 'Approve the grant form.', 'Garden Committee']) expect(text).toContain(words);
    }
  });

  it('says what a recipe has no place for', () => {
    const out = modelFromCall({ document: { recipe: 'report', title: 'Garden', summary: 'x', sections: [{ heading: 'A', paragraphs: ['b'] }], contact: 'Garden Committee' } });
    expect(out.ok && out.checks).toContain('a report has no place for "contact", so it is not in the file');
  });

  it('reads a report sent as its sections, with no pages and no recipe named', () => {
    const out = modelFromCall({ document: { kind: 'report', title: 'Garden', summary: 'Where it stands.', sections: [{ heading: 'Why now', paragraphs: ['The grant closes 12 March.'] }] } });
    expect(out).toMatchObject({ ok: true, value: { pages: [{ title: 'Summary' }, { title: 'Why now' }] } });
  });
});

describe('a title said once', () => {
  it('drops the same subject with another word for the paper, and keeps a real first heading', () => {
    expect(echoes('Ellery Street Community Garden Brief', 'Ellery Street Garden Brief')).toBe(true);
    expect(echoes('Ellery Street Garden costs', 'Ellery Street Garden Brief')).toBe(false);
    expect(echoes('Overview', 'Garden report')).toBe(false);
    const doc = forgiveDocument({ kind: 'report', title: 'Ellery Street Garden Brief', pages: [{ title: 'Ellery Street Community Garden Brief', blocks: [{ type: 'heading', text: 'Ellery Street Community Garden' }, { type: 'text', text: 'Forty families wait.' }] }] }) as { pages: { title?: string; blocks: unknown[] }[] };
    expect(doc.pages[0]!.title).toBeUndefined();
    expect(doc.pages[0]!.blocks).toEqual([{ type: 'text', text: 'Forty families wait.' }]);
  });
});

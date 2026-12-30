import { describe, expect, it } from 'vitest';
import { buildSample } from '../../samples/build';
import { deck } from '../../samples/deck';
import { officeFontDesign } from '../officeFonts';

describe('one Office font per role', () => {
  it('replaces each theme stack with a single name that Office has', () => {
    const { design } = buildSample(deck);
    const roles = officeFontDesign(design).tokens.filter((t) => ['font-display', 'font-sans', 'font-mono'].includes(t.name));
    expect(roles.length).toBeGreaterThan(0);
    for (const t of roles) expect(['"Georgia"', '"Arial"', '"Courier New"']).toContain(t.value);
  });
});

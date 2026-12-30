import { describe, expect, it } from 'vitest';
import { mergeSystems, tokensFromCss, tokensFromDesignMd, tokensFromTailwind } from '../designSystem';

describe('a design system from a project', () => {
  it('reads CSS custom properties and gives each one a kind', () => {
    const css = `:root { --color-accent: #1d4ed8; --font-display: Georgia, serif; --radius-md: 8px; --space-3: 12px; --shadow-card: 0 1px 2px rgba(0,0,0,.2); }`;
    const { tokens, refused } = tokensFromCss(css);
    expect(refused).toEqual([]);
    expect(tokens).toEqual([
      { name: 'colour-accent', value: '#1d4ed8', kind: 'colour' },
      { name: 'font-display', value: 'Georgia, serif', kind: 'font' },
      { name: 'radius-md', value: '8px', kind: 'radius' },
      { name: 'space-3', value: '12px', kind: 'space' },
      { name: 'shadow-card', value: '0 1px 2px rgba(0,0,0,.2)', kind: 'shadow' },
    ]);
  });

  it('refuses a value that carries an outside address, and says why', () => {
    const { tokens, refused } = tokensFromCss(':root { --hero: url(https://example.test/x.png); --ok: #111111; }');
    expect(tokens.map((t) => t.name)).toEqual(['ok']);
    expect(refused).toEqual([expect.objectContaining({ name: 'hero' })]);
    expect(refused[0]?.reason).toMatch(/Outside addresses/);
  });

  it('reads colours, fonts and radii from a Tailwind config, nested scales included', () => {
    const config = `module.exports = { theme: { extend: {
      colors: { accent: '#1d4ed8', brand: { 500: '#0f766e', DEFAULT: '#115e59' } },
      fontFamily: { display: 'Georgia', body: 'Arial' },
      borderRadius: { lg: '12px' },
    } } };`;
    const names = tokensFromTailwind(config).tokens.map((t) => [t.name, t.value]);
    expect(names).toEqual([
      ['colour-accent', '#1d4ed8'],
      ['colour-brand-500', '#0f766e'],
      ['colour-brand', '#115e59'],
      ['font-display', 'Georgia'],
      ['font-body', 'Arial'],
      ['radius-lg', '12px'],
    ]);
  });

  it('reads DESIGN.md token lines in a bullet or a table', () => {
    const md = `# Look\n\n- colour-ink: #111111\n- \`space-2\`: 8px\n\n| Token | Value |\n| --- | --- |\n| colour-paper | #f7f4ee |\n| font-body | Arial |\n`;
    const { tokens } = tokensFromDesignMd(md);
    expect(tokens.map((t) => [t.name, t.value])).toEqual([
      ['colour-ink', '#111111'],
      ['space-2', '8px'],
      ['colour-paper', '#f7f4ee'],
      ['font-body', 'Arial'],
    ]);
  });

  it('keeps the first source that names a token, in the order given', () => {
    const merged = mergeSystems(tokensFromCss(':root { --colour-accent: #111111; }'), tokensFromDesignMd('- colour-accent: #222222\n- colour-ink: #333333'));
    expect(merged.tokens).toEqual([
      { name: 'colour-accent', value: '#111111', kind: 'colour' },
      { name: 'colour-ink', value: '#333333', kind: 'colour' },
    ]);
  });
});

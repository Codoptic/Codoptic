import { describe, expect, it } from 'vitest';
import { assetIdsIn, cssValueProblem } from '../allow';
import { readHtml, writeHtml } from '../html';

const ALLOWED: Array<[string, string]> = [
  ['border-top-left-radius', '4px'], ['border-top-right-radius', '4px'], ['border-bottom-right-radius', '4px'], ['border-bottom-left-radius', '4px'],
  ['text-shadow', '0 1px 2px #000'], ['clip-path', 'inset(0 round 8px)'], ['clip-path', 'circle(50%)'], ['clip-path', 'polygon(0 0, 100% 0, 50% 100%)'],
  ['background-clip', 'text'], ['-webkit-background-clip', 'text'], ['-webkit-text-fill-color', 'transparent'], ['rotate', '45deg'], ['scale', '1.2'],
  ['grid-area', 'hero'], ['grid-template-areas', '"a b"'], ['grid-auto-flow', 'dense'], ['grid-auto-rows', 'auto'], ['grid-auto-columns', '1fr'],
  ['justify-items', 'center'], ['justify-self', 'end'], ['place-self', 'center'], ['columns', '2'], ['column-count', '3'], ['text-wrap', 'balance'],
  ['hyphens', 'auto'], ['text-indent', '2em'], ['font-variant-numeric', 'tabular-nums'], ['font-feature-settings', '"liga" 1'], ['font-stretch', 'condensed'],
  ['text-underline-offset', '3px'], ['text-decoration-color', 'red'], ['text-decoration-thickness', '2px'], ['border-collapse', 'collapse'],
  ['border-spacing', '4px'], ['table-layout', 'fixed'], ['isolation', 'isolate'], ['mask-image', 'linear-gradient(#000, transparent)'],
  ['-webkit-mask-image', 'radial-gradient(circle, #000, transparent)'], ['writing-mode', 'vertical-rl'], ['margin-inline', '4px'], ['margin-block', '2px'],
  ['padding-inline', '4px'], ['padding-block', '2px'], ['inset-inline', '0'], ['inset-block', '0'], ['overflow-wrap', 'anywhere'],
  ['-webkit-line-clamp', '2'], ['-webkit-box-orient', 'vertical'], ['stroke-linecap', 'round'], ['stroke-dasharray', '4 2'], ['accent-color', 'red'],
  ['direction', 'rtl'], ['background-image', 'linear-gradient(#000, #fff), asset(hero)'], ['background-image', 'asset(hero)'],
];

describe('the CSS the reader allows', () => {
  it.each(ALLOWED)('keeps %s: %s', (name, value) => {
    const { root, dropped } = readHtml(`<div style="${name}: ${value.replace(/"/g, "'")}">x</div>`);
    expect(dropped).toEqual([]);
    expect(Object.keys(root.children[0] && 'tag' in root.children[0] ? root.children[0].style : root.style).length).toBeGreaterThan(0);
  });

  it('names every refused property and value, so the agent learns', () => {
    const { dropped } = readHtml('<div style="clip-path:url(x.svg);mask-image:url(m.png);clip-path:red;font-family:x;behavior:x">x</div>');
    expect(dropped.length).toBe(4); // font-family is allowed, so only these four go
    expect(dropped.every((d) => d.reason.length > 0)).toBe(true);
  });

  it('refuses a clip-path that is not a basic shape, and a mask that is not a gradient', () => {
    expect(cssValueProblem('red', 'clip-path')).toMatch(/basic shape/);
    expect(cssValueProblem('url(x)', 'mask-image')).toMatch(/Outside/);
    expect(cssValueProblem('red', 'mask-image')).toMatch(/gradient or none/);
    expect(cssValueProblem('inset(0)', 'clip-path')).toBeNull();
  });
});

describe('asset(<id>) for pictures in styles', () => {
  it('reads the asset ids a style names', () => {
    expect(assetIdsIn('linear-gradient(#000, #fff), asset(hero)')).toEqual(['hero']);
    expect(assetIdsIn('asset(a-1), asset(b_2)')).toEqual(['a-1', 'b_2']);
  });

  it('refuses a malformed asset call', () => {
    expect(cssValueProblem('asset(bad id)')).toMatch(/asset\(<id>\)/);
    expect(cssValueProblem('asset(../x)')).toMatch(/asset\(<id>\)/);
  });

  it('writes asset(id) as the picture variable the frame fills in', () => {
    const { root } = readHtml('<div style="background-image: linear-gradient(#000, #fff), asset(hero)">x</div>');
    const html = writeHtml(root.children[0] && 'tag' in root.children[0] ? root.children[0] : root, { asset: () => undefined });
    expect(html).toContain('background-image:linear-gradient(#000, #fff), var(--asset-hero)');
  });

  it('marks a picture with its asset id and keeps its address only when one is given', () => {
    const { root } = readHtml('<img src="asset:logo1" alt="Logo">');
    const pending = writeHtml(root, { asset: () => undefined });
    expect(pending).toContain('data-asset="logo1"');
    expect(pending).not.toContain('src=');
    const given = writeHtml(root, { asset: () => 'data:image/png;base64,AAAA' });
    expect(given).toContain('src="data:image/png;base64,AAAA"');
  });
});

// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { cleanSvg } from '@/lib/share/clean';

describe('picture names and ids are replaced', () => {
  it('data-name, titles and ids go; ids are renumbered and their references follow; aria-label stays', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" id="PLANT_ROOT" aria-label="Spring cover" data-name="PLANT_DATA"><defs><linearGradient id="PLANT_GRAD"/></defs>' +
      '<rect title="PLANT_TITLE" fill="url(#PLANT_GRAD)" data-name="PLANT_LAYER"/><use href="#PLANT_GRAD"/></svg>';
    const out = cleanSvg(Buffer.from(svg))!;
    const text = out.bytes.toString('utf8');
    expect(text).not.toContain('PLANT_');
    expect(text).toContain('aria-label="Spring cover"');
    expect(text).toMatch(/id="p1"/);
    expect(text).toContain('url(#p2)'.replace('p2', text.match(/id="(p\d+)"[^>]*\/>/)?.[1] ?? 'x'));
  });
});

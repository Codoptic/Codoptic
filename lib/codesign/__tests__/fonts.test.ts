import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BUNDLED_FACES, bundledFacesFor, faceById, staticWeightFor, OFL_COMMENT } from '../fonts';
import { readBundledFace, bundledFontUrls } from '../fonts-read';
import { previewDocument, PREVIEW_CSP } from '../preview';
import { designHtml } from '../export/html';
import type { Design, DesignElement } from '../types';

/** A design with one board whose root has the given style and children, and the given font tokens and assets. */
function designWith(opts: { root?: Partial<DesignElement>; children?: DesignElement[]; tokens?: string[]; assets?: Design['assets'] } = {}): Design {
  const child = (id: string, style: Record<string, string>, text = 'Words'): DesignElement => ({ id, tag: 'p', style, children: [{ text }] } as DesignElement);
  return {
    format: 1, id: 'd1', title: 'Fonts', revision: 1, pages: [{ id: 'p', name: 'P' }], notes: [], tweaks: [], states: {}, components: [], comments: [], createdAt: 0, updatedAt: 0,
    tokens: (opts.tokens ?? []).map((value, i) => ({ name: `font-${i}`, value, kind: 'font', label: 'Font' })),
    assets: opts.assets ?? {},
    boards: [{
      id: 'b', name: 'B', page: 'p', kind: 'screen', x: 0, y: 0, w: 320, h: 200,
      root: { id: 'root', tag: 'div', style: {}, children: opts.children ?? [child('t', { 'font-family': 'system-ui' })], ...opts.root },
    }],
  } as unknown as Design;
}

const ids = (design: Design) => bundledFacesFor(design).map((f) => f.id);

describe('bundled fonts: which files a design needs', () => {
  it('chooses nothing for a design that names no bundled family', () => {
    expect(bundledFacesFor(designWith())).toEqual([]);
  });

  it('chooses the Inter 400 Latin and Latin-extended files for a design that uses Inter at its default weight', () => {
    expect(ids(designWith({ tokens: ['Inter, system-ui, sans-serif'] }))).toEqual([
      'bundled-inter-400-normal-latin',
      'bundled-inter-400-normal-latin-ext',
    ]);
  });

  it('chooses only the static Inter weights its elements ask for, with the browser matching for a weight it lacks', () => {
    const design = designWith({
      tokens: ['Inter, sans-serif'],
      children: [
        { id: 'a', tag: 'p', style: { 'font-family': 'Inter', 'font-weight': '600' }, children: [{ text: 'A' }] } as DesignElement,
        { id: 'b', tag: 'p', style: { 'font-family': 'Inter', 'font-weight': 'bold' }, children: [{ text: 'B' }] } as DesignElement,
        { id: 'c', tag: 'p', style: { 'font-family': 'Inter', 'font-weight': '650' }, children: [{ text: 'C' }] } as DesignElement,
      ],
    });
    const weights = bundledFacesFor(design).filter((f) => f.subset === 'latin').map((f) => f.weight);
    expect(weights).toEqual(['400', '600', '700']);
  });

  it('chooses the single variable file of Source Serif 4 and JetBrains Mono, not the static Inter files', () => {
    const design = designWith({ tokens: ['"Source Serif 4", Georgia, serif', '"JetBrains Mono", monospace'] });
    expect(bundledFacesFor(design).map((f) => `${f.family}|${f.weight}|${f.subset}`)).toEqual([
      'Source Serif 4|200 900|latin',
      'Source Serif 4|200 900|latin-ext',
      'JetBrains Mono|100 800|latin',
      'JetBrains Mono|100 800|latin-ext',
    ]);
  });

  it('adds the italic faces only when the design uses italic', () => {
    const plain = ids(designWith({ tokens: ['Inter'] }));
    const italic = ids(designWith({ tokens: ['Inter'], children: [{ id: 'i', tag: 'em', style: { 'font-style': 'italic' }, children: [{ text: 'x' }] } as DesignElement] }));
    expect(plain.some((id) => id.includes('italic'))).toBe(false);
    expect(italic).toContain('bundled-inter-400-italic-latin');
  });

  it('leaves a bundled family out when the design uploads its own font with the same name', () => {
    const design = designWith({
      tokens: ['Inter'],
      assets: { f1: { file: 'inter.woff2', mime: 'font/woff2', name: 'inter.woff2', family: 'Inter' } } as unknown as Design['assets'],
    });
    expect(ids(design)).toEqual([]);
  });

  it('names faces by id, and refuses an id it does not list', () => {
    expect(faceById('bundled-inter-400-normal-latin')?.family).toBe('Inter');
    expect(faceById('../../etc/passwd')).toBeUndefined();
    expect(faceById('bundled-inter-450-normal-latin')).toBeUndefined();
  });

  it('points every listed face at a file that is installed in the project', () => {
    for (const face of BUNDLED_FACES) expect(existsSync(resolve('node_modules', face.file)), face.file).toBe(true);
  });

  it('matches a static weight the way the browser does', () => {
    const available = [400, 500, 600, 700, 800];
    expect(staticWeightFor(650, available)).toBe(700);
    expect(staticWeightFor(300, available)).toBe(400);
    expect(staticWeightFor(450, available)).toBe(500);
    expect(staticWeightFor(900, available)).toBe(800);
  });
});

describe('bundled fonts: bytes on the server', () => {
  it('reads a listed face as a WOFF2 file, once', async () => {
    const face = faceById('bundled-jetbrains-mono-var-normal-latin')!;
    const first = await readBundledFace(face);
    expect(first?.subarray(0, 4).toString('latin1')).toBe('wOF2');
    expect(await readBundledFace(face)).toBe(first);
  });

  it('gives data addresses only for the faces the design needs', async () => {
    const urls = await bundledFontUrls(designWith({ tokens: ['Inter'] }));
    expect(Object.keys(urls).sort()).toEqual(['bundled-inter-400-normal-latin', 'bundled-inter-400-normal-latin-ext']);
    for (const url of Object.values(urls)) expect(url).toMatch(/^data:font\/woff2;base64,[A-Za-z0-9+/]+=*$/);
  });
});

describe('bundled fonts: the preview and the exports', () => {
  it('writes into the preview only the faces the design uses, and keeps the strict policy', async () => {
    const design = designWith({ tokens: ['Inter'] });
    const urls = await bundledFontUrls(design);
    const html = previewDocument(design, 'b', { assets: urls });
    expect(html.match(/@font-face/g)).toHaveLength(2);
    expect(html).toContain('font-family: "Inter"');
    expect(html).not.toContain('Source Serif');
    expect(html).not.toContain('JetBrains');
    expect(html).toContain(PREVIEW_CSP);
    expect(PREVIEW_CSP).toContain("font-src blob: data:");
    expect(html).not.toMatch(/https?:\/\//);
  });

  it('writes no font into the preview when the bytes were not given', () => {
    const html = previewDocument(designWith({ tokens: ['Inter'] }), 'b');
    expect(html).not.toContain('@font-face');
  });

  it('writes the licence line and the used faces into an exported HTML file, and no other font', async () => {
    const design = designWith({ tokens: ['"JetBrains Mono", monospace'] });
    const html = designHtml(design, ['b'], { assets: await bundledFontUrls(design) });
    expect(html).toContain(OFL_COMMENT);
    expect(html.match(/@font-face/g)).toHaveLength(2);
    expect(html).toContain('font-family: "JetBrains Mono"');
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain("font-src data:");
  });

  it('writes no licence line when no bundled font is used', () => {
    expect(designHtml(designWith(), ['b'])).not.toContain('SIL Open Font License');
  });

  it('does not write a font it was not asked for from a name in the assets', async () => {
    const design = designWith({ tokens: ['Inter'] });
    const html = designHtml(design, ['b'], { assets: { 'bundled-jetbrains-mono-var-normal-latin': 'data:font/woff2;base64,AAAA' } });
    expect(html).not.toContain('@font-face');
  });
});

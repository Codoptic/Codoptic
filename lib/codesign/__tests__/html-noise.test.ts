import { describe, expect, it } from 'vitest';
import { readHtml } from '../html';
import type { DesignElement, DesignNode } from '../types';

/** Every piece of text in the tree, in order. */
function allText(node: DesignNode): string[] {
  if (!('tag' in node)) return [node.text];
  return node.children.flatMap(allText);
}

describe('page wrapper text never becomes content (a)', () => {
  it('drops the text of a title, a head and a comment', () => {
    const html = '<!doctype html><html><head><title>Brightwell Labs — Cover</title><meta charset="utf-8"></head><body><!-- make it calm --><div class="x">Soil sensors</div></body></html>';
    const { root } = readHtml(html);
    const text = allText(root).join(' ');
    expect(text).not.toContain('Brightwell Labs');
    expect(text).not.toContain('make it calm');
    expect(text).toContain('Soil sensors');
  });

  it('drops the text of a style or script that sits in the body', () => {
    const html = '<div><style>.a{color:red}</style><script>alert(1)</script><p>Hello</p></div>';
    const { root } = readHtml(html);
    expect(allText(root).join(' ')).not.toMatch(/color:red|alert/);
  });
});

describe('a picture with no asset (c)', () => {
  it('is not left as a broken picture: it becomes a plain panel and is reported', async () => {
    const { fixPictures } = await import('../agent/pictures-fix');
    const el: DesignElement = { id: 'hero', tag: 'img', attrs: { src: 'asset:nosuchpic1', alt: 'Orchard' }, style: { width: '400px', height: '300px' }, children: [] };
    const root: DesignElement = { id: 'root', tag: 'div', style: {}, children: [el] };
    const notes = fixPictures(root, {});
    const after = root.children[0] as DesignElement;
    expect(after.tag).not.toBe('img');
    expect(after.attrs?.src).toBeUndefined();
    expect(notes).toEqual([expect.stringMatching(/no picture|place_picture/i)]);
  });

  it('keeps a picture that is in the design', async () => {
    const { fixPictures } = await import('../agent/pictures-fix');
    const el: DesignElement = { id: 'hero', tag: 'img', attrs: { src: 'asset:abcdef012345', alt: 'Orchard' }, style: {}, children: [] };
    const root: DesignElement = { id: 'root', tag: 'div', style: {}, children: [el] };
    expect(fixPictures(root, { abcdef012345: { file: 'abcdef012345.png', mime: 'image/png', name: 'x' } as never })).toEqual([]);
    expect((root.children[0] as DesignElement).tag).toBe('img');
  });
});

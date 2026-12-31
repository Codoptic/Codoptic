/**
 * A picture that is not in the design must not leave a broken image on the page, and the layout must not depend on it. It
 * becomes a dashed panel of the same size, and the reply says so, so the model knows to fill it with place_picture.
 */
import type { Design, DesignElement } from '../types';

const ASSET_SRC = /^asset:([a-f0-9]{12})$/;

/** Changes the tree in place. Returns one note for each picture that was replaced. */
export function fixPictures(root: DesignElement, assets: Design['assets']): string[] {
  const notes: string[] = [];
  const visit = (el: DesignElement): void => {
    el.children = el.children.map((child) => {
      if (!('tag' in child)) return child;
      if (child.tag === 'img') {
        const src = child.attrs?.src ?? '';
        const id = ASSET_SRC.exec(src)?.[1];
        if (id && assets[id]) return child;
        const alt = (child.attrs?.alt ?? '').trim();
        notes.push(`A picture${alt ? ` ("${alt.slice(0, 60)}")` : ''} has no picture in the design, so a dashed panel was put in its place. Make or place one with place_picture.`);
        const panel: DesignElement = {
          id: child.id,
          tag: 'div',
          style: { ...child.style, background: 'var(--colour-paper)', border: '1px dashed var(--colour-muted)' },
          children: [],
        };
        return panel;
      }
      visit(child);
      return child;
    });
  };
  visit(root);
  return notes;
}

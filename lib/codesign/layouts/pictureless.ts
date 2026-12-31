/**
 * Picture layouts that draw a stand-in field when no picture is given. With no picture in the design and none that can be
 * made, they are not used: the plan or board is changed to the layout named here, which needs no picture. Pure.
 */
import { findLayout } from './catalogue';

/** A picture layout, and the layout that replaces it when there is no picture. Only those whose build draws a stand-in. */
export const STAND_IN_FOR: Readonly<Record<string, string>> = {
  'poster-picture': 'poster-drawing',
  'poster-arch': 'poster-drawing',
  'social-picture': 'social-announce',
};

export interface PictureChoice {
  id: string;
  /** The layout asked for, when it was changed. */
  from?: string;
}

/** The layout to draw: the one asked for, or its stand-in when there is no picture. */
export function layoutWithoutPicture(id: string, hasPicture: boolean): PictureChoice {
  const stand = hasPicture ? undefined : STAND_IN_FOR[id];
  return stand ? { id: stand, from: id } : { id };
}

/** Whether a picture can be drawn: one is in the design already, or one can be made. */
export function pictureAvailable(assets: Record<string, unknown>, canMake: boolean): boolean {
  return Object.keys(assets).length > 0 || canMake;
}

/** The sentence that tells the person and the model why a layout was changed. */
export function standInNote(choice: PictureChoice): string {
  return choice.from ? `${choice.from} needs a picture, and there is none in the design or that can be made, so ${choice.id} is used.` : '';
}

/** True when every stand-in and its replacement exist in the library, in the same family and sizes. Used by tests. */
export function standInsAreSound(): boolean {
  return Object.entries(STAND_IN_FOR).every(([from, to]) => {
    const a = findLayout(from);
    const b = findLayout(to);
    return !!a && !!b && a.family === b.family && b.sizes.some((s) => a.sizes.includes(s));
  });
}

import type { PictureSpot } from './proof';

/**
 * Where screenshots go. There is no upload: `gh` cannot attach a picture to a description, and adding a branch or a release
 * only to hold pictures is a change nobody asked for. So on a private repository the pictures stay on this Mac and are listed
 * by path. On a public repository they are withheld, because a picture of a private screen must never be published unasked.
 */
export function pictureSpot(input: { visibility: 'PUBLIC' | 'PRIVATE' | 'INTERNAL'; screenshots: string[] }): PictureSpot {
  if (!input.screenshots.length) return { kind: 'none' };
  if (input.visibility === 'PUBLIC') return { kind: 'withheld', count: input.screenshots.length };
  return { kind: 'listed', paths: input.screenshots };
}

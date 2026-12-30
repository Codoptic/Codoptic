/** The design a picture belongs to, read from the name Tic gives a design picture: design-<id>-<board>.png. Null for any other file. */
const DESIGN_PICTURE = /^design-([a-f0-9]{16})-[A-Za-z0-9_-]+\.png$/;

export function designIdFromPictureName(name: string): string | null {
  const match = DESIGN_PICTURE.exec(name);
  return match ? match[1]! : null;
}

export function designHref(id: string): string | null {
  return /^[a-f0-9]{16}$/.test(id) ? `/codesign/${id}` : null;
}

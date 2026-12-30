/**
 * A saved picture's name, made from what was asked: the first few words, lower case, letters and digits joined by dashes.
 * A name already taken gets a number. Nothing from the request can become a path, because only letters, digits and dashes remain.
 */
export function pictureNameFor(prompt: string, extension: string, taken: (name: string) => boolean): string {
  const words = prompt.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const base = (words.slice(0, 6).join('-').slice(0, 48).replace(/-+$/, '') || 'picture');
  let name = `${base}.${extension}`;
  for (let n = 2; taken(name); n += 1) name = `${base}-${n}.${extension}`;
  return name;
}

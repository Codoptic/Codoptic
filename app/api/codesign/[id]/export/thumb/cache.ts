/** The key a home picture is cached under: one per design and revision, so an edit makes a new one. */
export function thumbCacheKey(id: string, revision: number): string {
  return `${id}:${revision}`;
}

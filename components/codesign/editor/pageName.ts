/** The name for a new page: "Page" with the smallest number that no page already has, so two pages never share a name. */
export function nextPageName(names: string[]): string {
  const used = new Set(names);
  let n = 1;
  while (used.has(`Page ${n}`)) n++;
  return `Page ${n}`;
}

export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

/** Line diff by longest common subsequence. Very large inputs fall back to replacing everything. */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n?/g, '\n').split('\n');
  const b = after.replace(/\r\n?/g, '\n').split('\n');
  // Most changes touch a small part of a file: the lines the two share at each end need no comparing.
  const head: DiffLine[] = [];
  const tail: DiffLine[] = [];
  while (a.length && b.length && a[head.length] === b[head.length] && head.length < Math.min(a.length, b.length)) head.push({ kind: 'same', text: a[head.length]! });
  a.splice(0, head.length);
  b.splice(0, head.length);
  while (a.length && b.length && a[a.length - 1] === b[b.length - 1]) {
    tail.unshift({ kind: 'same', text: a.pop()! });
    b.pop();
  }
  const n = a.length;
  const m = b.length;
  if (n * m > 4_000_000) {
    return [...head, ...a.map((t) => ({ kind: 'removed' as const, text: t })), ...b.map((t) => ({ kind: 'added' as const, text: t })), ...tail];
  }
  const width = m + 1;
  const table = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const out: DiffLine[] = head;
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i]! });
      i++;
      j++;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      out.push({ kind: 'removed', text: a[i]! });
      i++;
    } else {
      out.push({ kind: 'added', text: b[j]! });
      j++;
    }
  }
  while (i < n) out.push({ kind: 'removed', text: a[i++]! });
  while (j < m) out.push({ kind: 'added', text: b[j++]! });
  return out.concat(tail);
}

/** The changed lines with three lines around them, as a unified diff's body. */
export function compactDiff(lines: DiffLine[], around = 3): { text: string; hunks: number } {
  const near = new Set<number>();
  lines.forEach((line, index) => {
    if (line.kind !== 'same') for (let at = index - around; at <= index + around; at += 1) near.add(at);
  });
  const out: string[] = [];
  let hunks = 0;
  let before = 1;
  let after = 1;
  lines.forEach((line, index) => {
    if (near.has(index)) {
      if (!near.has(index - 1) || index === 0) {
        hunks += 1;
        out.push(`@@ -${before} +${after} @@`);
      }
      out.push(`${line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '}${line.text}`);
    }
    if (line.kind !== 'added') before += 1;
    if (line.kind !== 'removed') after += 1;
  });
  return { text: out.join('\n'), hunks };
}

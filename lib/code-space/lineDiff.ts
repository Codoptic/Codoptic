/** One unified diff for every place that shows or applies a change. */

/** Past this many edits the changed stretch is shown as one replacement: the search costs the square of it. */
const MAX_EDITS = 1_000;
const CONTEXT_LINES = 3;

type Op = { kind: ' ' | '-' | '+'; text: string };

/** Lines of both versions. A final newline both share is not a line of its own; one that only one side has is. */
function toLines(before: string, after: string): [string[], string[]] {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  const endsA = before === '' || before.endsWith('\n');
  const endsB = after === '' || after.endsWith('\n');
  if (endsA && endsB) {
    if (a.length) a.pop();
    if (b.length) b.pop();
  }
  return [a, b];
}

/** Myers' shortest edit script: keeps every line the two versions share, in order. */
function shortestEdit(a: string[], b: string[]): Op[] {
  const replaced = (): Op[] => [...a.map((text): Op => ({ kind: '-', text })), ...b.map((text): Op => ({ kind: '+', text }))];
  if (!a.length || !b.length) return replaced();
  const limit = Math.min(a.length + b.length, MAX_EDITS);
  const offset = limit + 1;
  const v = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= limit; d += 1) {
    trace.push(v.slice(offset - d - 1, offset + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!) ? v[offset + k + 1]! : v[offset + k - 1]! + 1;
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x += 1;
      v[offset + k] = x;
      if (x >= a.length && x - k >= b.length) return walkBack(a, b, trace, d);
    }
  }
  return replaced();
}

function walkBack(a: string[], b: string[], trace: Int32Array[], last: number): Op[] {
  const ops: Op[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = last; d > 0; d -= 1) {
    const row = trace[d]!;
    const at = (k: number) => row[k + d + 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const fromK = down ? k + 1 : k - 1;
    const fromX = at(fromK);
    const fromY = fromX - fromK;
    while (x > fromX && y > fromY) {
      if (down ? y === fromY + 1 : x === fromX + 1) break;
      ops.push({ kind: ' ', text: a[--x]! });
      y -= 1;
    }
    if (down) ops.push({ kind: '+', text: b[--y]! });
    else ops.push({ kind: '-', text: a[--x]! });
  }
  while (x > 0) ops.push({ kind: ' ', text: a[--x]! });
  return ops.reverse();
}

export function unifiedDiff(filePath: string, before: string, after: string): string {
  if (before === after) return '';
  const [a, b] = toLines(before, after);
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head += 1;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail += 1;
  const same = (lines: string[]): Op[] => lines.map((text) => ({ kind: ' ', text }));
  const ops = [...same(a.slice(0, head)), ...shortestEdit(a.slice(head, a.length - tail), b.slice(head, b.length - tail)), ...same(a.slice(a.length - tail))];

  const out = [`--- a/${filePath}`, `+++ b/${filePath}`];
  let oldLine = 1;
  let newLine = 1;
  let index = 0;
  while (index < ops.length) {
    if (ops[index]!.kind === ' ') {
      index += 1;
      oldLine += 1;
      newLine += 1;
      continue;
    }
    const lead = Math.min(CONTEXT_LINES, index);
    let start = index - lead;
    // Context already printed by the previous hunk cannot be here: hunks closer than two contexts are joined below.
    let end = index;
    let quiet = 0;
    for (let i = index; i < ops.length && quiet <= CONTEXT_LINES * 2; i += 1) {
      if (ops[i]!.kind === ' ') quiet += 1;
      else {
        quiet = 0;
        end = i + 1;
      }
    }
    end = Math.min(ops.length, end + CONTEXT_LINES);
    const hunk = ops.slice(start, end);
    const oldCount = hunk.filter((op) => op.kind !== '+').length;
    const newCount = hunk.filter((op) => op.kind !== '-').length;
    const oldStart = oldLine - lead;
    const newStart = newLine - lead;
    // An empty side names the line before it, as git does.
    out.push(`@@ -${oldCount ? oldStart : oldStart - 1},${oldCount} +${newCount ? newStart : newStart - 1},${newCount} @@`);
    for (const op of hunk) out.push(`${op.kind}${op.text}`);
    start = end;
    oldLine = oldStart + oldCount;
    newLine = newStart + newCount;
    index = start;
  }
  return `${out.join('\n')}\n`;
}

export function countChanges(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  // Lines each side still has in this hunk. Once both are used up, a following "--- a/file" names the next file.
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of diff.split('\n')) {
    const hunk = oldLeft <= 0 && newLeft <= 0 ? /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line) : null;
    if (hunk) {
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[2] ?? 1);
    } else if (newLeft > 0 && line.startsWith('+')) {
      additions += 1;
      newLeft -= 1;
    } else if (oldLeft > 0 && line.startsWith('-')) {
      deletions += 1;
      oldLeft -= 1;
    } else if (!line.startsWith('\\')) {
      oldLeft -= 1;
      newLeft -= 1;
    }
  }
  return { additions, deletions };
}

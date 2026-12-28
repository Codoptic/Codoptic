import { open } from 'node:fs/promises';

/**
 * Calls `onLine` for each line of a file that contains one of `needles`. Reads in chunks and tests the raw bytes first, so a line
 * that cannot matter is never decoded or parsed. Lines are never kept after the call: only the caller's counts survive.
 */
export async function forEachMatchingLine(file: string, needles: Buffer[], onLine: (line: string) => void): Promise<{ bytes: number }> {
  const handle = await open(file, 'r');
  const chunk = Buffer.allocUnsafe(1 << 20);
  let carry: Buffer | null = null;
  let bytes = 0;
  const take = (line: Buffer) => {
    if (line.length && needles.some((needle) => line.includes(needle))) onLine(line.toString('utf8'));
  };
  try {
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
      if (bytesRead === 0) break;
      bytes += bytesRead;
      const fresh: Buffer = Buffer.from(chunk.subarray(0, bytesRead));
      const data: Buffer = carry ? Buffer.concat([carry, fresh]) : fresh;
      let start = 0;
      for (;;) {
        const end = data.indexOf(0x0a, start);
        if (end < 0) break;
        take(data.subarray(start, end));
        start = end + 1;
      }
      carry = start < data.length ? data.subarray(start) : null;
    }
    if (carry) take(carry);
  } finally {
    await handle.close();
  }
  return { bytes };
}

import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LegacyJsonCodeSpaceStore } from '../serverStore';

let dir = '';
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('LegacyJsonCodeSpaceStore', () => {
  it('never shows a reader a half-written file while updates run', async () => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'store-atomic-'));
    const store = new LegacyJsonCodeSpaceStore(path.join(dir, 'server-store.json'));
    const big = 'x'.repeat(200_000);
    const updates = Array.from({ length: 30 }, (_, index) =>
      store.update((data) => {
        (data as unknown as Record<string, unknown>).blob = `${big}${index}`;
      }),
    );
    let writing = true;
    const done = Promise.all(updates).finally(() => {
      writing = false;
    });
    let reads = 0;
    while (writing) {
      await store.read(); // throws "Unexpected end of JSON input" if it lands mid-write
      reads += 1;
    }
    await done;
    expect(reads).toBeGreaterThan(0);
    // The previous good generation is kept beside the store (audit F5); no temporary file may be left behind.
    const names = readdirSync(dir).sort();
    expect(names).toEqual(['server-store.json', 'server-store.json.prev']);
    expect(names.some((name) => name.endsWith('.tmp'))).toBe(false);
  });
});

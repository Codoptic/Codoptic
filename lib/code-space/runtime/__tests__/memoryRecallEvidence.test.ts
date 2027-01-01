import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MemoryManager, PROJECT_MEMORY_DIR } from '../memoryManager';

// Round six W2.5 fix: a lookup needs real evidence (a folder or file name, or two uncommon words), not one common word.

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'codoptic-recall-evidence-'));
  await mkdir(path.join(root, PROJECT_MEMORY_DIR), { recursive: true });
  await writeFile(path.join(root, PROJECT_MEMORY_DIR, 'release.md'), '# Release\nShip with the release script, then tag the version after the build.\n', 'utf8');
  await writeFile(path.join(root, PROJECT_MEMORY_DIR, 'billing-rounding.md'), '# Billing rounding\nInvoices in lib/billing round each line with roundToCents before totals.\n', 'utf8');
  await writeFile(path.join(root, PROJECT_MEMORY_DIR, 'colours.md'), '# Colour names\nColour names are keys in the palette table; the name of a colour is its key.\n', 'utf8');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const found = async (text: string) => (await new MemoryManager().recallNew(root, text, new Set())).map((entry) => entry.path);

describe('a memory lookup needs real evidence', () => {
  it('finds billing for a folder the memory names, and nothing else for that path', async () => {
    expect(await found('lib/billing/invoice.ts')).toEqual(['memories/billing-rounding.md']);
  });

  it('finds nothing for paths whose names no memory has', async () => {
    expect(await found('lib/search/index.ts')).toEqual([]);
    expect(await found('components/menu/Menu.tsx')).toEqual([]);
    expect(await found('app/api/health/route.ts')).toEqual([]);
  });

  it('does not match on common words in errors', async () => {
    expect(await found('Error: expected 3 to be 4 at tests/menu.test.ts')).toEqual([]);
    expect(await found("Cannot read properties of undefined (reading 'name')")).toEqual([]);
  });

  it('finds billing for an error that names a billing function', async () => {
    expect(await found('TypeError: roundToCents is not a function at lib/billing/invoice.ts')).toEqual(['memories/billing-rounding.md']);
  });

  it('matches whole words only', async () => {
    expect(await found('the releasers file')).toEqual([]);
  });
});

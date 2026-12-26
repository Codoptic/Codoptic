import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkDrift, type DriftReport } from '../checkDrift';
import { nodeEvidence } from '../evidence';

const DSL = [
  'Auth [source: "lib/auth.ts:2"]',
  'Store [source: "lib/store.ts:1"]',
  'Gone [source: "lib/gone.ts:1"]',
  'Plain',
  'Auth > Store: saves',
].join('\n');

function emptyReport(): DriftReport {
  return {
    recordedCommit: null,
    currentCommit: null,
    isGit: false,
    checked: 0,
    unchanged: 0,
    invalid: [],
    missing: [],
    moved: [],
    lines: [],
    newModules: [],
    preparedRequest: null,
    updates: [],
  };
}

describe('nodeEvidence', () => {
  it('marks a sourced box linked, a box without source as no-source, and says so in words', () => {
    const evidence = nodeEvidence(DSL, emptyReport());
    expect(evidence.Auth?.state).toBe('linked');
    expect(evidence.Auth?.text).toMatch(/Linked/);
    expect(evidence.Plain?.state).toBe('no-source');
    expect(evidence.Plain?.text).toMatch(/No source/);
  });

  it('maps missing and unreadable sources to removed, and moved files or lines to moved', () => {
    const report: DriftReport = {
      ...emptyReport(),
      missing: [{ nodeName: 'Gone', source: 'lib/gone.ts:1', path: 'lib/gone.ts', line: 1 }],
      invalid: [{ nodeName: 'Store', source: 'lib/store.ts:1', path: 'lib/store.ts', line: 1, reason: 'outside' }],
      moved: [{ nodeName: 'Auth', source: 'lib/auth.ts:2', path: 'lib/auth.ts', line: 2, to: 'lib/session/auth.ts', via: 'git' }],
    };
    const evidence = nodeEvidence(DSL, report);
    expect(evidence.Gone?.state).toBe('removed');
    expect(evidence.Store?.state).toBe('removed');
    expect(evidence.Auth?.state).toBe('moved');
  });

  it('treats a line that moved inside its file as moved', () => {
    const report: DriftReport = {
      ...emptyReport(),
      lines: [{ nodeName: 'Auth', source: 'lib/auth.ts:2', path: 'lib/auth.ts', line: 2, symbol: 'Auth', suggestedLine: 9 }],
    };
    expect(nodeEvidence(DSL, report).Auth?.state).toBe('moved');
  });
});

describe('nodeEvidence against a real check', () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'codoptic-evidence-'));
    mkdirSync(join(root, 'lib'));
    writeFileSync(join(root, 'lib/auth.ts'), 'export function Auth() {}\nexport const x = 1;\n');
    writeFileSync(join(root, 'lib/store.ts'), 'export class Store {}\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('reads Gone as removed and Auth as linked when the files are where the diagram says', async () => {
    const dsl = ['Auth [source: "lib/auth.ts:1"]', 'Store [source: "lib/store.ts:1"]', 'Gone [source: "lib/gone.ts:1"]'].join('\n');
    const report = await checkDrift({ root, dsl, commit: null });
    const evidence = nodeEvidence(dsl, report);
    expect(evidence.Auth?.state).toBe('linked');
    expect(evidence.Store?.state).toBe('linked');
    expect(evidence.Gone?.state).toBe('removed');
  });
});

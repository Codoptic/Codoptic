import { mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkDrift } from '@/lib/diagram-drift/checkDrift';
import { applyDriftUpdates } from '@/lib/diagram-drift/applyDrift';
import { git, makeFolder, makeRepo, writeFiles } from './fixtures';

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function track<T extends { root: string }>(fixture: T): T {
  cleanup.push(fixture.root);
  return fixture;
}

/** A plain folder fixture, tracked for removal. */
function trackDir(root: string): { root: string } {
  cleanup.push(root);
  return { root };
}

const SESSION = 'export const x = 1;\nexport function createSession() {}\n';

describe('checkDrift in a git repository', () => {
  it('reports nothing when the diagram still matches the code', async () => {
    const { root, commit } = track(makeRepo({ 'src/session.ts': SESSION }));
    const report = await checkDrift({ root, commit, dsl: 'Session [source: "src/session.ts:2"]' });
    expect(report.checked).toBe(1);
    expect(report.unchanged).toBe(1);
    expect(report.missing).toEqual([]);
    expect(report.moved).toEqual([]);
    expect(report.lines).toEqual([]);
    expect(report.updates).toEqual([]);
    expect(report.isGit).toBe(true);
  });

  it('marks a deleted file as missing and updates the diagram to say so', async () => {
    const { root, commit } = track(makeRepo({ 'src/session.ts': SESSION, 'src/other.ts': 'export const other = 1;\n' }));
    git(root, ['rm', '-q', 'src/session.ts']);
    git(root, ['commit', '-q', '-m', 'remove session']);
    const dsl = 'Session [source: "src/session.ts:2"]\nOther [source: "src/other.ts"]';
    const report = await checkDrift({ root, commit, dsl });
    expect(report.missing.map((m) => m.nodeName)).toEqual(['Session']);
    expect(report.updates).toContainEqual({ nodeName: 'Session', kind: 'mark-removed', was: 'src/session.ts:2' });
    const next = applyDriftUpdates(dsl, report.updates);
    expect(next).toContain('(source removed from the code)');
    expect(next).not.toContain('src/session.ts');
  });

  it('follows a file moved with git mv and rewrites its path in one update', async () => {
    const { root, commit } = track(makeRepo({ 'src/session.ts': SESSION }));
    mkdirSync(path.join(root, 'src/auth'));
    git(root, ['mv', 'src/session.ts', 'src/auth/session.ts']);
    git(root, ['commit', '-q', '-m', 'move']);
    const report = await checkDrift({ root, commit, dsl: 'Session [source: "src/session.ts:2"]' });
    expect(report.moved).toEqual([expect.objectContaining({ nodeName: 'Session', to: 'src/auth/session.ts', via: 'git' })]);
    expect(report.missing).toEqual([]);
    expect(report.updates).toEqual([{ nodeName: 'Session', kind: 'set-source', source: 'src/auth/session.ts:2' }]);
  });

  it('follows a renamed file that also had edits, when git still sees a rename', async () => {
    const original = Array.from({ length: 30 }, (_, i) => `export const value${i} = ${i};`).join('\n') + '\n';
    const { root, commit } = track(makeRepo({ 'src/session.ts': original }));
    git(root, ['mv', 'src/session.ts', 'src/session-store.ts']);
    writeFiles(root, { 'src/session-store.ts': original.replace('value3 = 3', 'value3 = 33') });
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'rename and edit']);
    const report = await checkDrift({ root, commit, dsl: 'Session [source: "src/session.ts:4"]' });
    expect(report.moved).toEqual([expect.objectContaining({ to: 'src/session-store.ts', via: 'git' })]);
  });

  it('matches a moved file by similar content when git cannot see a rename (new file not added)', async () => {
    const body = Array.from({ length: 12 }, (_, i) => `export const line${i} = ${i};`).join('\n') + '\n';
    const { root, commit } = track(makeRepo({ 'src/session.ts': body }));
    rmSync(path.join(root, 'src/session.ts'));
    writeFileSync(path.join(root, 'src/moved-session.ts'), body);
    const report = await checkDrift({ root, commit, dsl: 'Session [source: "src/session.ts"]' });
    expect(report.moved).toEqual([expect.objectContaining({ to: 'src/moved-session.ts', via: 'content' })]);
  });

  it('handles spaces and unicode in moved paths', async () => {
    const { root, commit } = track(makeRepo({ 'src/ünï dir/my file.ts': SESSION }));
    mkdirSync(path.join(root, 'lib'));
    git(root, ['mv', 'src/ünï dir/my file.ts', 'lib/ünï file name.ts']);
    git(root, ['commit', '-q', '-m', 'move odd names']);
    const report = await checkDrift({ root, commit, dsl: 'Session [source: "src/ünï dir/my file.ts:2"]' });
    expect(report.moved).toEqual([expect.objectContaining({ to: 'lib/ünï file name.ts', via: 'git' })]);
  });

  it('reports a line that no longer holds the named symbol and suggests the nearest line that does', async () => {
    const { root, commit } = track(makeRepo({ 'src/session.ts': SESSION }));
    writeFiles(root, { 'src/session.ts': 'export const x = 1;\nexport function login() {}\n\n// session store lives here\n' });
    git(root, ['commit', '-q', '-am', 'rename function']);
    const report = await checkDrift({ root, commit, dsl: 'Session [source: "src/session.ts:2"]' });
    expect(report.lines).toEqual([expect.objectContaining({ nodeName: 'Session', line: 2, suggestedLine: 4 })]);
    expect(report.updates).toEqual([{ nodeName: 'Session', kind: 'set-source', source: 'src/session.ts:4' }]);
  });

  it('does not report a line that never held the name while it is unchanged, and follows it when it moves', async () => {
    const zones = "export function zoneFor(postcode) {\n  return 'metro';\n}\n";
    const { root, commit } = track(makeRepo({ 'src/zones.js': zones }));
    const dsl = '"Delivery areas" [source: "src/zones.js:1"]';
    expect(await checkDrift({ root, commit, dsl })).toMatchObject({ unchanged: 1, lines: [], updates: [] });
    writeFiles(root, { 'src/zones.js': `// Postcodes\n\n${zones}` });
    expect(await checkDrift({ root, commit, dsl })).toMatchObject({ unchanged: 0, lines: [{ suggestedLine: 3 }] });
  });

  it('lists code files in the diagram folders that no node covers, and prepares a request without sending it', async () => {
    const { root, commit } = track(makeRepo({ 'src/session.ts': SESSION, 'src/token.ts': 'export const t = 1;\n', 'src/session.test.ts': 'test\n' }));
    const report = await checkDrift({ root, commit, dsl: 'Session [source: "src/session.ts:2"]' });
    expect(report.newModules).toEqual([{ path: 'src/token.ts', folder: 'src' }]);
    expect(report.preparedRequest).toContain('src/token.ts');
    expect(report.updates).toEqual([]);
  });

  it('refuses paths that climb out of the project, absolute paths and secret files, without reading them', async () => {
    const { root, commit } = track(makeRepo({ 'src/session.ts': SESSION, '.env': 'TOKEN=secret\n' }));
    const dsl = [
      'Escape [source: "../outside.ts:1"]',
      'Absolute [source: "/etc/hosts"]',
      'Secret [source: ".env"]',
      'Session [source: "src/session.ts:2"]',
    ].join('\n');
    const report = await checkDrift({ root, commit, dsl });
    const reasons = Object.fromEntries(report.invalid.map((i) => [i.nodeName, i.reason]));
    expect(Object.keys(reasons).sort()).toEqual(['Absolute', 'Escape', 'Secret']);
    expect(report.unchanged).toBe(1);
  });

  it('does not follow a symbolic link out of the project', async () => {
    const outside = trackDir((makeFolder({ 'secret-notes.ts': 'export const s = 1;\n' })));
    const { root, commit } = track(makeRepo({ 'src/session.ts': SESSION }));
    symlinkSync(path.join(outside.root, 'secret-notes.ts'), path.join(root, 'src/link.ts'));
    const report = await checkDrift({ root, commit, dsl: 'Link [source: "src/link.ts:1"]' });
    expect(report.invalid).toEqual([expect.objectContaining({ nodeName: 'Link' })]);
    expect(report.missing).toEqual([]);
  });

  it('refuses a recorded commit that is not a commit id', async () => {
    const { root } = track(makeRepo({ 'src/session.ts': SESSION }));
    const report = await checkDrift({ root, commit: '--output=/tmp/x', dsl: 'Session [source: "src/session.ts:2"]' });
    expect(report.recordedCommit).toBeNull();
    expect(report.unchanged).toBe(1);
  });
});

describe('checkDrift in a folder that is not a git repository', () => {
  it('matches a moved file by its unique name', async () => {
    const root = trackDir((makeFolder({ 'src/session.ts': SESSION, 'src/other.ts': 'export const o = 1;\n' })));
    mkdirSync(path.join(root.root, 'src/auth'));
    writeFileSync(path.join(root.root, 'src/auth/session.ts'), SESSION);
    rmSync(path.join(root.root, 'src/session.ts'));
    const report = await checkDrift({ root: root.root, commit: null, dsl: 'Session [source: "src/session.ts:2"]' });
    expect(report.isGit).toBe(false);
    expect(report.moved).toEqual([expect.objectContaining({ to: 'src/auth/session.ts', via: 'name' })]);
  });

  it('reports a missing file when its name matches more than one file that does not hold the symbol', async () => {
    const root = trackDir((makeFolder({ 'src/session.ts': SESSION })));
    mkdirSync(path.join(root.root, 'a'));
    mkdirSync(path.join(root.root, 'b'));
    writeFileSync(path.join(root.root, 'a/session.ts'), 'export const q = 1;\n');
    writeFileSync(path.join(root.root, 'b/session.ts'), 'export const r = 2;\n');
    rmSync(path.join(root.root, 'src/session.ts'));
    const report = await checkDrift({ root: root.root, commit: null, dsl: 'Session [source: "src/session.ts:2"]' });
    expect(report.moved).toEqual([]);
    expect(report.missing).toHaveLength(1);
  });
});

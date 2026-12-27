import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ToolCall } from '@/lib/agent/providers';
import type { CodeAgentContext } from '@/lib/code-space/runtime/tools/context';
import { reverseInspect, reverseNative, reverseOpen, reverseTrace } from '@/lib/code-space/runtime/tools/reverseTools';
import { appOverview, skipCounts } from '../overview';
import { ReverseRefusal } from '../scan';
import { cutAround, readPart, READ_WINDOW, traceTerm } from '../trace';
import { extractTarget } from '../extract';
import { fingerprint, scanTarget } from '../runner';
import { classifyTarget, openTarget, type TargetRecord } from '../target';
import { makeAsar, recordFor, tempState, writeTree } from './fixtures';

let state: { dir: string; cleanup: () => void };
let work: string;

beforeEach(() => {
  state = tempState();
  work = mkdtempSync(path.join(os.tmpdir(), 'codoptic-scale-'));
});

afterEach(() => {
  state.cleanup();
  rmSync(work, { recursive: true, force: true });
});

const call = (name: string, input: Record<string, unknown>): ToolCall => ({ id: `${name}-1`, name, input } as unknown as ToolCall);
const ctx = (): CodeAgentContext => ({ root: work }) as unknown as CodeAgentContext;
const idOf = (text: string): string => /Target id: (t_[0-9a-f]{12})/.exec(text)?.[1] ?? '';

/** An app whose own code is small, plus libraries that would drown it if they were read. */
function demoApp(): Record<string, string | Buffer> {
  return {
    'package.json': JSON.stringify({ name: 'demo-app', version: '3.1.0', main: 'dist/main.js', dependencies: { react: '^18.2.0', electron: '^30.0.0' } }),
    'dist/main.js': 'const win = new BrowserWindow();\nfetch("/api/real");\nlocalStorage.getItem("session_key");\n// fetch("/api/comment-only")\n/* "/api/in-block-comment" */\n',
    'dist/preload.js': 'contextBridge.exposeInMainWorld("api", {});',
    'renderer/index.html': '<html><script src="./app.js"></script></html>',
    'node_modules/react/package.json': JSON.stringify({ name: 'react', version: '18.2.0' }),
    'node_modules/react/index.js': 'exports.x = "/api/library-route";\n',
    'node_modules/empty/package.json': JSON.stringify({ version: '0.0.1' }),
    'vendor/proto.js': '/** "/api/proto-comment" */\nvar a = "/api/proto-vendor";\n',
  };
}

describe('the app comes first and libraries are summarised', () => {
  it('reads the app code, skips comment lines and never reads library code', () => {
    const folder = path.join(work, 'demo');
    writeTree(folder, demoApp());
    const scan = extractTarget(recordFor(folder, 'folder'));
    const endpoints = scan.facts.filter((f) => f.kind === 'endpoint' || f.kind === 'route').map((f) => f.value);
    expect(endpoints).toContain('/api/real');
    expect(endpoints).not.toContain('/api/comment-only');
    expect(endpoints).not.toContain('/api/in-block-comment');
    expect(endpoints).not.toContain('/api/library-route');
    expect(endpoints).not.toContain('/api/proto-vendor');
    // Library summaries: a named package gives one line; a package.json with no name gives nothing.
    const libraries = scan.facts.filter((f) => f.kind === 'library');
    expect(libraries.map((f) => `${f.key}@${f.value}`)).toEqual(['react@18.2.0']);
    expect(scan.members.some((m) => m.path.startsWith('node_modules/'))).toBe(false);
    expect(scan.facts.some((f) => f.kind === 'member' && f.where.startsWith('node_modules/'))).toBe(false);
  });

  it('says what the app itself is in the overview', () => {
    const folder = path.join(work, 'demo2');
    writeTree(folder, demoApp());
    const overview = appOverview(extractTarget(recordFor(folder, 'folder')));
    expect(overview).toMatchObject({ name: 'demo-app', version: '3.1.0', main: 'dist/main.js', root: '.' });
    expect(overview.renderer).toEqual(['renderer/index.html']);
    expect(overview.preload).toEqual(['dist/preload.js']);
    expect(overview.frameworks).toEqual(['electron', 'react']);
    expect(overview.folders.map((f) => f.name)).toEqual(expect.arrayContaining(['dist', 'renderer']));
  });

  it('caps each kind separately, so strings cannot use up the routes', () => {
    const folder = path.join(work, 'caps');
    const many = Array.from({ length: 400 }, (_, i) => `const s${i} = "the quick brown fox number ${i}";`).join('\n');
    writeTree(folder, { 'big.js': `${many}\nfetch("/api/last");` });
    const scan = extractTarget(recordFor(folder, 'folder'));
    expect(scan.kindCounts.string).toBeLessThanOrEqual(300);
    expect(scan.cappedKinds).toContain('string');
    expect(scan.facts.some((f) => f.value === '/api/last')).toBe(true);
  });
});

describe('an .app bundle reads its own app.asar', () => {
  it('opens Contents/Resources/app.asar, even when it is larger than one file may be read', () => {
    const bundle = path.join(work, 'Demo.app');
    writeTree(bundle, { 'Contents/Info.plist': '<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleName</key><string>Demo</string></dict></plist>' });
    const big = Buffer.alloc(33 * 1024 * 1024, 1);
    writeTree(bundle, { 'Contents/Resources/app.asar': makeAsar({ 'package.json': JSON.stringify({ name: 'nested', version: '1.0.0' }), 'dist/main.js': 'fetch("/api/inside");', 'dist/blob.bin': big }) });
    const scan = extractTarget(recordFor(bundle, 'app_bundle'));
    expect(scan.facts.some((f) => f.kind === 'endpoint' && f.value === '/api/inside' && f.where === 'Contents/Resources/app.asar/dist/main.js:1')).toBe(true);
    expect(scan.manifests.map((m) => m.path)).toEqual(['Contents/Resources/app.asar/package.json']);
    expect(scan.skipped.some((s) => s.path.endsWith('app.asar') && /per-file read limit/.test(s.reason))).toBe(false);
  });
});

describe('trace reaches a nested app.asar', () => {
  it('finds a term inside the bundle\'s own app.asar, with the archive path in the hit', () => {
    const bundle = path.join(work, 'Trace.app');
    writeTree(bundle, { 'Contents/Info.plist': '<plist version="1.0"><dict/></plist>' });
    writeTree(bundle, { 'Contents/Resources/app.asar': makeAsar({ 'dist/main.js': 'const x = 1;\nfetch("/api/nested");\n' }) });
    const result = traceTerm(recordFor(bundle, 'app_bundle'), '/api/nested');
    expect(result.totalHits).toBe(1);
    expect(result.shown[0]?.fact.where).toBe('Contents/Resources/app.asar/dist/main.js:2');
  });
});

describe('trace limits', () => {
  it('shows at most three hits per file, counts the rest, and cuts a long line around the hit', () => {
    const folder = path.join(work, 'trace');
    const longLine = `${'x'.repeat(600)}needle${'y'.repeat(600)}`;
    writeTree(folder, {
      'app/main.js': `${'needle\n'.repeat(10)}`,
      // Twelve on one line, as minified code has them: the file with the most comes first.
      'app/long.js': `${longLine.repeat(12)}\n`,
      'app/more1.js': 'needle\n'.repeat(5),
      'app/more2.js': 'needle\n'.repeat(5),
      'app/more3.js': 'needle\n'.repeat(5),
      'app/more4.js': 'needle\n'.repeat(5),
      'app/more5.js': 'needle\n'.repeat(5),
      'app/more6.js': 'needle\n'.repeat(5),
      'app/more7.js': 'needle\n'.repeat(5),
      'app/more8.js': 'needle\n'.repeat(5),
      'app/more9.js': 'needle\n'.repeat(5),
      'app/more10.js': 'needle\n'.repeat(5),
      'app/more11.js': 'needle\n'.repeat(5),
    });
    const result = traceTerm(recordFor(folder, 'folder'), 'needle');
    expect(result.totalHits).toBe(10 + 12 + 55);
    expect(result.shown[0]?.fact.where).toBe('app/long.js:1');
    expect(result.shown.length).toBeLessThanOrEqual(30);
    const perFile = new Map<string, number>();
    for (const hit of result.shown) perFile.set(hit.fact.where.split(':')[0] ?? '', (perFile.get(hit.fact.where.split(':')[0] ?? '') ?? 0) + 1);
    for (const count of perFile.values()) expect(count).toBeLessThanOrEqual(3);
    const longShown = result.shown.find((hit) => hit.fact.where.startsWith('app/long.js'));
    expect(longShown?.text.length).toBeLessThanOrEqual(165);
    expect(longShown?.text).toContain('needle');
    expect(cutAround('a'.repeat(100), 50, 1)).toBe('a'.repeat(100));
  });
});

describe('skipped parts are counted once, by reason', () => {
  it('groups skip reasons with their numbers removed', () => {
    const folder = path.join(work, 'skips');
    writeTree(folder, { 'a/.env': 'X=1', 'b/.env': 'Y=2', 'c/.npmrc': 'z' });
    const scan = extractTarget(recordFor(folder, 'folder'));
    const counts = skipCounts(scan);
    expect(counts).toEqual([{ reason: 'environment file that may hold credentials, not read', count: 2 }, { reason: 'credential file, not read', count: 1 }]);
  });
});

describe('the child process keeps the event loop free, and the cache answers the second question', () => {
  it('reads a 60 MB asar with the main thread free, and answers the second question from the saved scan', async () => {
    const file = path.join(work, 'big.asar');
    const blobs: Record<string, Buffer> = {};
    for (let i = 0; i < 6; i += 1) blobs[`assets/blob${i}.bin`] = Buffer.alloc(10 * 1024 * 1024, 1);
    writeFileSync(file, makeAsar({
      'package.json': JSON.stringify({ name: 'big-app', version: '9.9.9', dependencies: { react: '^18' } }),
      'dist/main.js': 'fetch("/api/big");\n',
      ...blobs,
    }));
    expect(statSync(file).size).toBeGreaterThan(60 * 1024 * 1024);
    const opened = await openTarget({ absPath: file, right: 'own' });
    if (!opened.ok) throw new Error(opened.message);
    const record = opened.record;

    let worst = 0;
    let last = Date.now();
    const timer = setInterval(() => {
      const now = Date.now();
      worst = Math.max(worst, now - last);
      last = now;
    }, 20);
    const started = Date.now();
    const first = await scanTarget(record);
    const firstMs = Date.now() - started;
    clearInterval(timer);

    expect(first.fromCache).toBe(false);
    expect(first.scan.facts.some((f) => f.value === '/api/big')).toBe(true);
    // The read runs in the child; a block of the main thread stays far below the read time.
    expect(worst).toBeLessThan(1000);
    expect(firstMs).toBeGreaterThan(0);

    const again = Date.now();
    const second = await scanTarget(record);
    const secondMs = Date.now() - again;
    expect(second.fromCache).toBe(true);
    expect(secondMs).toBeLessThan(1000);
  }, 120_000);

  it('rescans when the target changes, because the fingerprint no longer matches', async () => {
    const folder = path.join(work, 'changing');
    writeTree(folder, { 'main.js': 'fetch("/api/one");' });
    const record: TargetRecord = recordFor(folder, 'folder', { id: 't_111111111111' });
    const before = fingerprint(record);
    writeFileSync(path.join(folder, 'main.js'), 'fetch("/api/two");');
    utimesSync(path.join(folder, 'main.js'), new Date(), new Date(Date.now() + 5000));
    expect(fingerprint(record)).not.toBe(before);
  });
});

describe('the tools', () => {
  it('overview lists the app and the skipped reasons once; other answers do not repeat them', async () => {
    const folder = path.join(work, 'tool-demo');
    writeTree(folder, { ...demoApp(), 'secret/.env': 'A=1' });
    const opened = await reverseOpen(call('reverse_open', { path: folder, right: 'own' }), ctx());
    const id = idOf(opened.content);
    const overview = await reverseInspect(call('reverse_inspect', { target: id, what: 'overview' }));
    expect(overview.content).toMatch(/App: demo-app 3\.1\.0/);
    expect(overview.content).toMatch(/Skipped, by reason:/);
    const routes = await reverseInspect(call('reverse_inspect', { target: id, what: 'routes' }));
    expect(routes.content).not.toMatch(/Skipped/);
    expect(routes.content).toMatch(/\/api\/real/);
  });

  it('trace prints the shown counts per file and says how many more there are', async () => {
    const folder = path.join(work, 'tool-trace');
    writeTree(folder, { 'app.js': 'needle\n'.repeat(6), 'node_modules/lib/x.js': 'needle\n' });
    const opened = await reverseOpen(call('reverse_open', { path: folder, right: 'own' }), ctx());
    const id = idOf(opened.content);
    const result = await reverseTrace(call('reverse_trace', { target: id, term: 'needle' }));
    expect(result.content).toMatch(/Showing up to 3 per file and 30 in all/);
    expect(result.content).toMatch(/Not shown: app\.js: 3 more/);
  });

  it('reverse_native refuses a source file, and says plainly when REA is not installed for a program', async () => {
    const folder = path.join(work, 'tool-native');
    writeTree(folder, { 'main.js': 'x' });
    const source = await reverseOpen(call('reverse_open', { path: folder, right: 'own' }), ctx());
    const refused = await reverseNative(call('reverse_native', { target: idOf(source.content), command: 'inspect-native-exports' }));
    expect(refused.isError).toBe(true);
    expect(refused.content).toMatch(/works only on compiled programs/);

    const program = path.join(work, 'tool');
    writeFileSync(program, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe]), Buffer.alloc(64)]));
    expect(await classifyTarget(program)).toBe('native');
    const opened = await reverseOpen(call('reverse_open', { path: program, right: 'own' }), ctx());
    const savedPath = process.env.PATH;
    process.env.PATH = '/nonexistent-dir';
    const missing = await reverseNative(call('reverse_native', { target: idOf(opened.content), command: 'inspect-native-exports' }));
    process.env.PATH = savedPath;
    expect(missing.isError).toBe(true);
    expect(missing.content).toMatch(/REA is not installed/);
    const badCommand = await reverseNative(call('reverse_native', { target: idOf(opened.content), command: 'decompile' }));
    expect(badCommand.content).toMatch(/must be one of inspect-macho, inspect-native-exports/);
  });
});

describe('reading a section of a file', () => {
  it('centres on a term, pages through its places, masks credentials and refuses what is protected', () => {
    const folder = path.join(work, 'read');
    const key = `AKIA${'ABCDEFGH23456789'}`;
    writeTree(folder, {
      'app/main.js': `var long = "${'a'.repeat(20_000)}first needle${'b'.repeat(20_000)}second needle";\nconst awsKey = "${key}";\n`,
      '.env': 'TOKEN=abcdefghijklmnop\n',
    });
    const record = recordFor(folder, 'folder');
    const one = readPart(record, { file: 'app/main.js', near: 'needle' });
    expect(one).toMatchObject({ page: 1, pages: 2 });
    expect(one.text).toContain('first needle');
    expect(one.text.length).toBeLessThanOrEqual(READ_WINDOW);
    const two = readPart(record, { file: 'app/main.js:1', near: 'needle', page: 2 });
    expect(two.text).toContain('second needle');
    expect(two.text).not.toContain(key);
    expect(readPart(record, { file: 'app/main.js', near: 'nowhere|second needle' }).text).toContain('second needle');
    expect(traceTerm(record, 'first needle|awsKey').totalHits).toBe(2);
    expect(() => readPart(record, { file: '.env' })).toThrow(ReverseRefusal);
    expect(() => readPart(record, { file: '../outside.js' })).toThrow(/no file/);
  });
});

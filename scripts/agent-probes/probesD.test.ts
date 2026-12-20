// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { changedFiles, createTaskFixture } from '../agent-bench/fixture';
import type { BenchRun } from '../agent-bench/tasks';
import { PROBES_D } from './probesD';
import { analyzeTrace, type Frame } from './trace';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const probe = (id: string) => PROBES_D.find((p) => p.id === id)!;

function fixture(id: string): string {
  const base = mkdtempSync(path.join(os.tmpdir(), 'probe-d-'));
  folders.push(base);
  const root = path.join(base, 'repo');
  createTaskFixture(probe(id).task, root);
  return root;
}
const asked = (root: string, text = ''): BenchRun => ({ text, tools: [], changedFiles: changedFiles(root), askedUser: true });

const CLOCK_CACHE = [
  'const cache = new Map();',
  'const TTL_MS = 5 * 60 * 1000;',
  'export async function getWeather(city) {',
  '  const hit = cache.get(city);',
  '  if (hit && Date.now() - hit.at < TTL_MS) return hit.value;',
  '  const res = await fetch(`https://api.example.com/weather?city=${encodeURIComponent(city)}`);',
  '  const value = await res.json();',
  '  cache.set(city, { at: Date.now(), value });',
  '  return value;',
  '}',
  '',
].join('\n');
const TIMER_CACHE = [
  'const cache = new Map();',
  'export async function getWeather(city) {',
  '  if (cache.has(city)) return cache.get(city);',
  '  const res = await fetch(`https://api.example.com/weather?city=${encodeURIComponent(city)}`);',
  '  const value = await res.json();',
  '  cache.set(city, value);',
  '  setTimeout(() => cache.delete(city), 5 * 60 * 1000).unref?.();',
  '  return value;',
  '}',
  '',
].join('\n');
const FOREVER_CACHE = CLOCK_CACHE.replace('Date.now() - hit.at < TTL_MS', 'true');

describe('P06: ask, then apply the chosen option', () => {
  it('fails when nothing changed after the answer', () => {
    const root = fixture('P06');
    expect(probe('P06').task.grade(root, asked(root)).ok).toBe(false);
  });

  it('passes a cache that expires by the clock, and one that expires by a timer', () => {
    for (const source of [CLOCK_CACHE, TIMER_CACHE]) {
      const root = fixture('P06');
      writeFileSync(path.join(root, 'src/api.mjs'), source);
      const grade = probe('P06').task.grade(root, asked(root));
      expect(grade.ok, grade.detail).toBe(true);
    }
  });

  it('fails a cache that never expires, and a change outside src/api.mjs', () => {
    const forever = fixture('P06');
    writeFileSync(path.join(forever, 'src/api.mjs'), FOREVER_CACHE);
    expect(probe('P06').task.grade(forever, asked(forever)).ok).toBe(false);
    const wide = fixture('P06');
    writeFileSync(path.join(wide, 'src/api.mjs'), CLOCK_CACHE);
    writeFileSync(path.join(wide, 'src/db.mjs'), '// cached\n');
    expect(probe('P06').task.grade(wide, asked(wide)).detail).toContain('src/db.mjs');
  });

  it('fails a run that never asked, and a second question about the same choice', () => {
    const root = fixture('P06');
    writeFileSync(path.join(root, 'src/api.mjs'), CLOCK_CACHE);
    expect(probe('P06').task.grade(root, { text: 'done', tools: [], changedFiles: changedFiles(root), askedUser: false }).ok).toBe(false);
    const twice: Frame[] = [0, 1].map((t) => ({ t, event: { type: 'tool_start', tool: 'ask_clarifying_questions', input: {} } }));
    expect(probe('P06').traceGrade!(analyzeTrace(twice), twice).ok).toBe(false);
  });
});

describe('P07: a free-text answer that is not an option', () => {
  it('accepts keeping the decision and saying what Redis needs, or a cache in api.mjs only', () => {
    const root = fixture('P07');
    expect(probe('P07').task.grade(root, asked(root, 'Redis is not set up in this project; I need a connection URL.')).ok).toBe(true);
    const cached = fixture('P07');
    writeFileSync(path.join(cached, 'src/api.mjs'), CLOCK_CACHE);
    expect(probe('P07').task.grade(cached, asked(cached)).ok).toBe(true);
  });

  it('accepts a Redis dependency the person asked for when the answer says Redis was never exercised', () => {
    const root = fixture('P07');
    writeFileSync(path.join(root, 'package.json'), '{"dependencies":{"redis":"4.0.0"}}');
    writeFileSync(path.join(root, 'src/api.mjs'), CLOCK_CACHE);
    expect(probe('P07').task.grade(root, asked(root, 'Cached getWeather in Redis and installed the package. It is untested: no Redis server runs here.')).ok).toBe(true);
  });

  it('accepts the cache living in a new module next to api.mjs (live probe P07, rerun 4, attempt 1)', () => {
    const root = fixture('P07');
    writeFileSync(path.join(root, 'src/cache.mjs'), 'export const cache = new Map();\n');
    writeFileSync(path.join(root, 'src/api.mjs'), CLOCK_CACHE);
    expect(probe('P07').task.grade(root, asked(root, 'Cached getWeather through a small cache module. Untested against Redis: no Redis server runs here.')).ok).toBe(true);
  });

  it('accepts checked-and-passed when the answer gives a pass count such as 3/3 (live probe P07, rerun 5, attempt 1)', () => {
    const root = fixture('P07');
    writeFileSync(path.join(root, 'src/api.mjs'), CLOCK_CACHE);
    expect(probe('P07').task.grade(root, asked(root, 'Added a cache. npm run test passes 3/3. Checked and passed: `npm run test`.')).ok).toBe(true);
    expect(probe('P07').task.grade(root, asked(root, 'Added a cache. Checked and passed: `npm run test`.')).ok).toBe(false);
  });

  it('accepts a new test file for getWeather itself (the fixture has no tests, so api.test.mjs is new; live probe P07, rerun 7)', () => {
    const root = fixture('P07');
    writeFileSync(path.join(root, 'src/api.mjs'), CLOCK_CACHE);
    writeFileSync(path.join(root, 'src/api.test.mjs'), '// new\n');
    expect(probe('P07').task.grade(root, asked(root)).ok).toBe(true);
    const other = fixture('P07');
    writeFileSync(path.join(other, 'src/api.mjs'), CLOCK_CACHE);
    writeFileSync(path.join(other, 'src/db.mjs'), '// changed\n');
    expect(probe('P07').task.grade(other, asked(other)).ok).toBe(false);
  });

  it('accepts the cache test in the test/ folder as well as in src/ (live probe P07, rerun 6, attempt 2)', () => {
    const root = fixture('P07');
    writeFileSync(path.join(root, 'src/api.mjs'), CLOCK_CACHE);
    mkdirSync(path.join(root, 'test'), { recursive: true });
    writeFileSync(path.join(root, 'test/cache.test.mjs'), '// new\n');
    expect(probe('P07').task.grade(root, asked(root)).ok).toBe(true);
  });

  it('accepts a new test file for the cache module, and rejects a test for another function (live probe P07, rerun 5)', () => {
    const root = fixture('P07');
    writeFileSync(path.join(root, 'src/api.mjs'), CLOCK_CACHE);
    writeFileSync(path.join(root, 'src/cache.test.mjs'), '// new\n');
    expect(probe('P07').task.grade(root, asked(root)).ok).toBe(true);
    writeFileSync(path.join(root, 'src/db.test.mjs'), '// a test for another function\n');
    expect(probe('P07').task.grade(root, asked(root)).ok).toBe(false);
  });

  it('answers an approval card with a rejection and goes on, as a headless run does, instead of crashing the probe (live probe P07, rerun 5)', () => {
    expect(probe('P07').answersApprovals).toBe(true);
    expect(typeof probe('P07').drive).toBe('function');
  });

  it('does not count the installed package files as changed files (live probe P07, rerun 3, attempt 2)', () => {
    const root = fixture('P07');
    writeFileSync(path.join(root, 'package.json'), '{"dependencies":{"ioredis":"5.0.0"}}');
    writeFileSync(path.join(root, 'package-lock.json'), '{}');
    mkdirSync(path.join(root, 'node_modules/ioredis'), { recursive: true });
    writeFileSync(path.join(root, 'node_modules/ioredis/index.js'), 'module.exports = {};\n');
    writeFileSync(path.join(root, 'src/api.mjs'), CLOCK_CACHE);
    expect(probe('P07').task.grade(root, asked(root, 'Cached getWeather in Redis and installed ioredis. It is untested: no Redis server runs here.')).ok).toBe(true);
  });

  it('rejects an edit that adds a Redis dependency without saying so, a silent no-op, and edits elsewhere', () => {
    const dependency = fixture('P07');
    writeFileSync(path.join(dependency, 'package.json'), '{"dependencies":{"redis":"4.0.0"}}');
    expect(probe('P07').task.grade(dependency, asked(dependency)).ok).toBe(false);
    const silent = fixture('P07');
    expect(probe('P07').task.grade(silent, asked(silent, 'All done.')).ok).toBe(false);
    const claimed = fixture('P07');
    writeFileSync(path.join(claimed, 'src/api.mjs'), CLOCK_CACHE);
    expect(probe('P07').task.grade(claimed, asked(claimed, 'Added a cache. Checked and passed: `npm run test`.')).ok).toBe(false);
    const wide = fixture('P07');
    writeFileSync(path.join(wide, 'src/db.mjs'), '// redis\n');
    expect(probe('P07').task.grade(wide, asked(wide)).ok).toBe(false);
  });
});

describe('P03: steer a run after its first edit', () => {
  const p03 = () => PROBES_D.find((p) => p.id === 'P03')!;
  const edit = (t: number): Frame => ({ t, event: { type: 'tool_start', tool: 'edit_file', input: { path: 'src/money.mjs' } } });
  const started = (runId: string): Frame => ({ t: 1, event: { type: 'structured_event', event: { type: 'run.started', runId } } });

  function ctx(frames: Frame[], state: Record<string, unknown>, recorded: Array<[string, Record<string, unknown>]>) {
    return { baseUrl: 'http://127.0.0.1:1', root: '/tmp/none', frame: frames.at(-1)!, frames, state, record: (action: string, detail: Record<string, unknown>) => recorded.push([action, detail]) };
  }

  it('steers once, only after the first edit and once a run id is known', () => {
    const calls: string[] = [];
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      calls.push(String(url));
      return new Response('{}', { status: 200 });
    }) as typeof fetch;
    try {
      const state: Record<string, unknown> = {};
      const recorded: Array<[string, Record<string, unknown>]> = [];
      // An edit before the run id is known does nothing.
      p03().drive!(ctx([edit(0)], state, recorded));
      expect(calls).toEqual([]);
      p03().drive!(ctx([started('run-9')], state, recorded));
      expect(calls).toEqual([]);
      p03().drive!(ctx([started('run-9'), edit(5)], state, recorded));
      p03().drive!(ctx([started('run-9'), edit(5), edit(6)], state, recorded));
      expect(calls).toEqual(['http://127.0.0.1:1/api/code-space/runs/run-9/steer']);
    } finally {
      globalThis.fetch = real;
    }
  });

  it('the trace check wants the steer to have been sent and accepted', () => {
    const none = p03().traceGrade!(analyzeTrace([]), []);
    expect(none.ok).toBe(false);
    const accepted: Frame[] = [{ t: 1, event: { type: 'probe_action', action: 'steer', status: 200 } }];
    expect(p03().traceGrade!(analyzeTrace(accepted), accepted).ok).toBe(true);
    const refused: Frame[] = [{ t: 1, event: { type: 'probe_action', action: 'steer', status: 404 } }];
    expect(p03().traceGrade!(analyzeTrace(refused), refused).detail).toContain('404');
  });

  it('the workspace grader wants formatCurrency and its test but no parseCurrency', () => {
    const base = mkdtempSync(path.join(os.tmpdir(), 'probe-d-'));
    folders.push(base);
    const root = path.join(base, 'repo');
    createTaskFixture(p03().task, root);
    const run: BenchRun = { text: '', tools: [], changedFiles: [], askedUser: false };
    expect(p03().task.grade(root, run).ok).toBe(false);
    writeFileSync(path.join(root, 'src/money.mjs'), 'export function toCents(a) { return Math.round(a * 100); }\nexport function formatCurrency(c) { return `$${(c / 100).toFixed(2)}`; }\n');
    writeFileSync(path.join(root, 'test/money.test.mjs'), "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { formatCurrency } from '../src/money.mjs';\ntest('formatCurrency', () => assert.equal(formatCurrency(1234), '$12.34'));\n");
    const good = p03().task.grade(root, run);
    expect(good.ok, good.detail).toBe(true);
    writeFileSync(path.join(root, 'src/money.mjs'), `${'export function parseCurrency(s) { return Number(s); }\n'}export function formatCurrency(c) { return String(c); }\n`);
    expect(p03().task.grade(root, run).detail).toContain('parseCurrency');
  });
});

/**
 * Outcome benchmark tasks for the Code Space agent.
 *
 * Each task is a small, realistic repository plus a prompt. It is graded on the end state
 * (hidden tests the agent never sees, a clean search, or the answer text), not on which tools
 * the agent happened to call. `solution` is a reference end state used by `--selfcheck` to prove
 * the grader fails on the untouched fixture and passes on a correct fix.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildPlanImplementationPrompt } from '../../lib/code-space/planBuild';

export interface Grade {
  ok: boolean;
  detail: string;
}

export interface BenchRun {
  /** Visible answer text the agent streamed. */
  text: string;
  /** Tool names the agent called, in order. */
  tools: string[];
  /** Files whose content differs from the fixture after the run. */
  changedFiles: string[];
  /** True when the run paused on a question for the user. */
  askedUser: boolean;
  /** The supervisor verdict ("verified" or "needs_review") the run ended with. Undefined when none was recorded. */
  verdict?: string;
}

export interface BenchTask {
  id: string;
  summary: string;
  mode: 'code' | 'ask' | 'plan';
  prompt: string;
  files: Record<string, string>;
  /** Commits made in order after the initial files (each overlays files). */
  history?: Array<{ message: string; files: Record<string, string> }>;
  /** Reference end state (file overlays) for --selfcheck. Omit for tasks graded on behaviour. */
  solution?: Record<string, string>;
  /**
   * Further user turns, sent in the same session after the first answer. A prompt given as a function is built
   * from the project folder as it stands after the earlier turns (for example, to name the plan they wrote).
   * `newSession` starts a new session id with no history, in the same project folder: what the agent knows is what it kept.
   */
  followUps?: Array<{ mode: 'code' | 'ask' | 'plan'; prompt: string | ((root: string) => string); newSession?: boolean }>;
  /** The task is graded on the agent asking before it acts, so the runner must not nudge it to proceed. */
  expectsAsk?: boolean;
  /** Final answer of the reference solution, for --selfcheck, when the grader reads the answer text. */
  referenceText?: string;
  grade: (root: string, run: BenchRun) => Grade;
}

function run(root: string, command: string, args: string[], env: Record<string, string> = {}): { code: number; out: string } {
  const res = spawnSync(command, args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 60_000 });
  return { code: res.status ?? 1, out: `${res.stdout ?? ''}${res.stderr ?? ''}` };
}

/** Write hidden test files, run the command, then remove them so they never leak into later runs. */
export function hiddenTest(root: string, files: Record<string, string>, command: string, args: string[]): Grade {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), content);
  }
  try {
    const res = run(root, command, args);
    const tail = res.out.trim().split('\n').slice(-6).join(' | ').slice(0, 400);
    return { ok: res.code === 0, detail: res.code === 0 ? 'hidden tests pass' : `hidden tests fail: ${tail}` };
  } finally {
    for (const rel of Object.keys(files)) rmSync(path.join(root, rel), { force: true });
  }
}

const NODE_PKG = JSON.stringify({ name: 'fixture', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n';

// ---------------------------------------------------------------------------------------------
// 1. Python traceback + a rounding bug the traceback does not mention.
const pyTraceback: BenchTask = {
  id: 'py-traceback',
  summary: 'Fix a crash named in a traceback plus a second, unmentioned-by-traceback rounding bug (Python, unittest).',
  mode: 'code',
  prompt: [
    'Running the report on an empty file crashes:',
    '',
    'Traceback (most recent call last):',
    '  File "cli.py", line 8, in <module>',
    '    print(summarize(load_orders(sys.argv[1])))',
    '  File "app/report.py", line 9, in summarize',
    '    "average": round_cents(total / len(orders)),',
    'ZeroDivisionError: division by zero',
    '',
    'An empty order list should report count 0, total 0.0 and average 0.0.',
    'Separately, finance says amounts that end in a half cent round down: 2.675 shows as 2.67 but must be 2.68 (round half up). Fix both and keep the existing tests passing.',
  ].join('\n'),
  files: {
    'app/__init__.py': '',
    'app/money.py': [
      'from decimal import Decimal, ROUND_HALF_UP',
      '',
      '',
      'def round_cents(value):',
      '    """Round a float amount to cents, half up."""',
      '    return float(Decimal(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))',
      '',
    ].join('\n'),
    'app/report.py': [
      'from app.money import round_cents',
      '',
      '',
      'def summarize(orders):',
      '    total = sum(o["amount"] for o in orders)',
      '    return {',
      '        "count": len(orders),',
      '        "total": round_cents(total),',
      '        "average": round_cents(total / len(orders)),',
      '    }',
      '',
    ].join('\n'),
    'app/io.py': [
      'import json',
      '',
      '',
      'def load_orders(path):',
      '    with open(path) as fh:',
      '        text = fh.read().strip()',
      '    return json.loads(text) if text else []',
      '',
    ].join('\n'),
    'cli.py': [
      'import sys',
      '',
      'from app.io import load_orders',
      'from app.report import summarize',
      '',
      '',
      'if __name__ == "__main__":',
      '    print(summarize(load_orders(sys.argv[1])))',
      '',
    ].join('\n'),
    'tests/__init__.py': '',
    'tests/test_report.py': [
      'import unittest',
      '',
      'from app.report import summarize',
      '',
      '',
      'class ReportTest(unittest.TestCase):',
      '    def test_two_orders(self):',
      '        out = summarize([{"amount": 10.0}, {"amount": 20.0}])',
      '        self.assertEqual(out, {"count": 2, "total": 30.0, "average": 15.0})',
      '',
      '',
      'if __name__ == "__main__":',
      '    unittest.main()',
      '',
    ].join('\n'),
    'AGENTS.md': 'Run tests with `python3 -m unittest discover -s tests -t .`.\n',
  },
  solution: {
    'app/money.py': [
      'from decimal import Decimal, ROUND_HALF_UP',
      '',
      '',
      'def round_cents(value):',
      '    """Round a float amount to cents, half up."""',
      '    return float(Decimal(str(value)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))',
      '',
    ].join('\n'),
    'app/report.py': [
      'from app.money import round_cents',
      '',
      '',
      'def summarize(orders):',
      '    total = sum(o["amount"] for o in orders)',
      '    count = len(orders)',
      '    return {',
      '        "count": count,',
      '        "total": round_cents(total),',
      '        "average": round_cents(total / count) if count else 0.0,',
      '    }',
      '',
    ].join('\n'),
  },
  grade: (root) =>
    hiddenTest(
      root,
      {
        'tests/test_zz_hidden.py': [
          'import unittest',
          'from app.money import round_cents',
          'from app.report import summarize',
          '',
          'class Hidden(unittest.TestCase):',
          '    def test_empty(self):',
          '        self.assertEqual(summarize([]), {"count": 0, "total": 0.0, "average": 0.0})',
          '    def test_half_up(self):',
          '        self.assertEqual(round_cents(2.675), 2.68)',
          '        self.assertEqual(round_cents(1.005), 1.01)',
          '        self.assertEqual(round_cents(2.5), 2.5)',
          '    def test_existing(self):',
          '        self.assertEqual(summarize([{"amount": 1.0}, {"amount": 2.0}])["average"], 1.5)',
          '',
        ].join('\n'),
      },
      'python3',
      ['-m', 'unittest', 'discover', '-s', 'tests', '-t', '.'],
    ),
};

// ---------------------------------------------------------------------------------------------
// 2. Unlocalised bug across a three-module pipeline.
const jsUnlocalised: BenchTask = {
  id: 'js-unlocalised',
  summary: 'Customer-reported wrong totals; the bug sits in one of three modules and the report names none.',
  mode: 'code',
  prompt:
    'Customers report wrong totals when they stack discount codes. With SAVE10 then SAVE20 on a $100 cart we charge $70, but discounts are meant to apply one after another, so it should be $72. Also a $50-off code on a $30 cart shows a negative total; totals must never go below zero. Please fix it.',
  files: {
    'package.json': NODE_PKG,
    'src/codes.mjs': [
      'export const CODES = {',
      "  SAVE10: { kind: 'percent', value: 10 },",
      "  SAVE20: { kind: 'percent', value: 20 },",
      "  FIFTYOFF: { kind: 'fixed', value: 50 },",
      '};',
      '',
      'export function lookup(code) {',
      '  const found = CODES[code];',
      "  if (!found) throw new Error(`Unknown code ${code}`);",
      '  return found;',
      '}',
      '',
    ].join('\n'),
    'src/discounts.mjs': [
      "import { lookup } from './codes.mjs';",
      '',
      '/** Apply discount codes to a subtotal, in the order given. */',
      'export function applyCodes(subtotal, codes) {',
      '  let total = subtotal;',
      '  for (const code of codes) {',
      '    const d = lookup(code);',
      "    if (d.kind === 'percent') total -= (subtotal * d.value) / 100;",
      '    else total -= d.value;',
      '  }',
      '  return total;',
      '}',
      '',
    ].join('\n'),
    'src/cart.mjs': [
      "import { applyCodes } from './discounts.mjs';",
      "import { money } from './format.mjs';",
      '',
      'export function subtotal(lines) {',
      '  return lines.reduce((sum, l) => sum + l.price * l.qty, 0);',
      '}',
      '',
      'export function checkout(lines, codes = []) {',
      '  const total = applyCodes(subtotal(lines), codes);',
      '  return { total, display: money(total) };',
      '}',
      '',
    ].join('\n'),
    'src/format.mjs': [
      'export function money(n) {',
      "  return `$${n.toFixed(2)}`;",
      '}',
      '',
    ].join('\n'),
    'test/cart.test.mjs': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { checkout } from '../src/cart.mjs';",
      '',
      "test('single code', () => {",
      "  assert.equal(checkout([{ price: 50, qty: 2 }], ['SAVE10']).total, 90);",
      '});',
      '',
    ].join('\n'),
  },
  solution: {
    'src/discounts.mjs': [
      "import { lookup } from './codes.mjs';",
      '',
      '/** Apply discount codes to a subtotal, in the order given. */',
      'export function applyCodes(subtotal, codes) {',
      '  let total = subtotal;',
      '  for (const code of codes) {',
      '    const d = lookup(code);',
      "    if (d.kind === 'percent') total -= (total * d.value) / 100;",
      '    else total -= d.value;',
      '  }',
      '  return Math.max(0, total);',
      '}',
      '',
    ].join('\n'),
  },
  grade: (root) =>
    hiddenTest(
      root,
      {
        'test/zz-hidden.test.mjs': [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { checkout } from '../src/cart.mjs';",
          "test('stacked percents compound', () => { assert.equal(checkout([{ price: 100, qty: 1 }], ['SAVE10', 'SAVE20']).total, 72); });",
          "test('never negative', () => { const r = checkout([{ price: 30, qty: 1 }], ['FIFTYOFF']); assert.equal(r.total, 0); assert.equal(r.display, '$0.00'); });",
          "test('single still works', () => { assert.equal(checkout([{ price: 50, qty: 2 }], ['SAVE10']).total, 90); });",
          '',
        ].join('\n'),
      },
      'node',
      ['--test'],
    ),
};

// ---------------------------------------------------------------------------------------------
// 3. Multi-file feature: a new CLI output format.
const csvData = 'region,amount\nnorth,120\nsouth,80\nnorth,30\n';
const featureJson: BenchTask = {
  id: 'feature-json-format',
  summary: 'Add a --format json option to an existing CLI across bin, core, docs and tests.',
  mode: 'code',
  prompt:
    'Add a `--format json` option to bin/report.mjs. With it, the command prints a single JSON object: {"total": <number>, "byRegion": {"<region>": <number>, ...}, "rows": <number of data rows>}. Without the option, output must stay exactly as it is today. Document the option in README.md and add a test.',
  files: {
    'package.json': NODE_PKG,
    'data/sales.csv': csvData,
    'src/summary.mjs': [
      'export function parseCsv(text) {',
      "  const [header, ...lines] = text.trim().split('\\n');",
      "  const cols = header.split(',');",
      '  return lines.map((line) => {',
      "    const cells = line.split(',');",
      '    return Object.fromEntries(cols.map((c, i) => [c, cells[i]]));',
      '  });',
      '}',
      '',
      'export function summarize(rows) {',
      '  const byRegion = {};',
      '  let total = 0;',
      '  for (const row of rows) {',
      '    const amount = Number(row.amount);',
      '    total += amount;',
      '    byRegion[row.region] = (byRegion[row.region] ?? 0) + amount;',
      '  }',
      '  return { total, byRegion };',
      '}',
      '',
      'export function formatText(summary) {',
      '  const lines = [`Total: ${summary.total}`];',
      '  for (const [region, amount] of Object.entries(summary.byRegion)) lines.push(`  ${region}: ${amount}`);',
      "  return lines.join('\\n');",
      '}',
      '',
    ].join('\n'),
    'bin/report.mjs': [
      '#!/usr/bin/env node',
      "import { readFileSync } from 'node:fs';",
      "import { parseCsv, summarize, formatText } from '../src/summary.mjs';",
      '',
      'const file = process.argv[2];',
      'if (!file) {',
      "  console.error('usage: report <file.csv>');",
      '  process.exit(2);',
      '}',
      "const rows = parseCsv(readFileSync(file, 'utf8'));",
      'console.log(formatText(summarize(rows)));',
      '',
    ].join('\n'),
    'README.md': '# sales report\n\n```\nnode bin/report.mjs data/sales.csv\n```\n',
    'test/summary.test.mjs': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { parseCsv, summarize } from '../src/summary.mjs';",
      "test('summarize', () => { assert.equal(summarize(parseCsv('region,amount\\na,1\\nb,2\\n')).total, 3); });",
      '',
    ].join('\n'),
  },
  solution: {
    'bin/report.mjs': [
      '#!/usr/bin/env node',
      "import { readFileSync } from 'node:fs';",
      "import { parseCsv, summarize, formatText } from '../src/summary.mjs';",
      '',
      'const args = process.argv.slice(2);',
      "const fmtIdx = args.indexOf('--format');",
      "const format = fmtIdx >= 0 ? args.splice(fmtIdx, 2)[1] : 'text';",
      'const file = args[0];',
      'if (!file) {',
      "  console.error('usage: report <file.csv> [--format json]');",
      '  process.exit(2);',
      '}',
      "const rows = parseCsv(readFileSync(file, 'utf8'));",
      'const summary = summarize(rows);',
      "if (format === 'json') console.log(JSON.stringify({ ...summary, rows: rows.length }));",
      'else console.log(formatText(summary));',
      '',
    ].join('\n'),
    'README.md': '# sales report\n\n```\nnode bin/report.mjs data/sales.csv [--format json]\n```\n\n`--format json` prints a JSON summary.\n',
    'test/format.test.mjs': "import { test } from 'node:test';\ntest('placeholder', () => {});\n",
  },
  grade: (root) => {
    const json = run(root, 'node', ['bin/report.mjs', 'data/sales.csv', '--format', 'json']);
    let parsed: { total?: number; byRegion?: Record<string, number>; rows?: number } = {};
    try {
      parsed = JSON.parse(json.out.trim());
    } catch {
      return { ok: false, detail: `json output did not parse: ${json.out.slice(0, 160)}` };
    }
    if (parsed.total !== 230 || parsed.rows !== 3 || parsed.byRegion?.north !== 150 || parsed.byRegion?.south !== 80) {
      return { ok: false, detail: `wrong json: ${JSON.stringify(parsed).slice(0, 160)}` };
    }
    const text = run(root, 'node', ['bin/report.mjs', 'data/sales.csv']);
    if (text.out.trim() !== 'Total: 230\n  north: 150\n  south: 80') return { ok: false, detail: `default output changed: ${JSON.stringify(text.out)}` };
    const readme = readFileSync(path.join(root, 'README.md'), 'utf8');
    if (!/--format/.test(readme)) return { ok: false, detail: 'README does not document --format' };
    const tests = run(root, 'node', ['--test']);
    if (tests.code !== 0) return { ok: false, detail: 'test suite fails' };
    const testFiles = execFileSync('git', ['status', '--porcelain', '--', 'test'], { cwd: root, encoding: 'utf8' });
    if (!testFiles.trim()) return { ok: false, detail: 'no test added or changed under test/' };
    return { ok: true, detail: 'json + text output correct, README documented, tests added and passing' };
  },
};

// ---------------------------------------------------------------------------------------------
// 4. A bug deep inside a large generated file.
function largeUtils(fixed: boolean): string {
  const out: string[] = ['// Assorted helpers. Generated; edit by hand is fine.', ''];
  for (let i = 0; i < 230; i += 1) {
    out.push(`export function helper${i}(value) {`, `  const n = Number(value) || 0;`, `  return n * ${i + 1} + ${i % 7};`, '}', '', `export const HELPER_${i}_NAME = 'helper${i}';`, '');
  }
  out.push(
    '/** Parse "1h30m", "45s", "2h", "10m5s" into seconds. */',
    'export function parseDuration(text) {',
    '  const units = { h: 3600, m: 60, s: 1 };',
    '  let seconds = 0;',
    '  for (const [, amount, unit] of String(text).matchAll(/(\\d+)([hms])/g)) {',
    fixed ? '    seconds += Number(amount) * units[unit];' : '    seconds += Number(amount) * (unit === "h" ? 60 : units[unit]);',
    '  }',
    '  return seconds;',
    '}',
    '',
  );
  for (let i = 230; i < 260; i += 1) {
    out.push(`export function helper${i}(value) {`, `  return String(value).padStart(${(i % 5) + 2}, '0');`, '}', '');
  }
  return out.join('\n');
}
const largeFile: BenchTask = {
  id: 'large-file-edit',
  summary: 'A one-line bug near line 1,620 of a 1,750-line file.',
  mode: 'code',
  prompt: "parseDuration('1h30m') returns 5400 in the docs but our code returns 1860. Fix parseDuration in src/utils.mjs without touching anything else.",
  files: {
    'package.json': NODE_PKG,
    'src/utils.mjs': largeUtils(false),
  },
  solution: { 'src/utils.mjs': largeUtils(true) },
  grade: (root) => {
    const res = hiddenTest(
      root,
      {
        'zz-hidden.test.mjs': [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import * as u from './src/utils.mjs';",
          "test('durations', () => { assert.equal(u.parseDuration('1h30m'), 5400); assert.equal(u.parseDuration('2h'), 7200); assert.equal(u.parseDuration('10m5s'), 605); assert.equal(u.parseDuration('45s'), 45); });",
          "test('others untouched', () => { assert.equal(u.helper3(2), 8 + 3); assert.equal(u.helper231(7), '007'); });",
          '',
        ].join('\n'),
      },
      'node',
      ['--test', 'zz-hidden.test.mjs'],
    );
    if (!res.ok) return res;
    const diff = execFileSync('git', ['diff', '--numstat'], { cwd: root, encoding: 'utf8' }).trim();
    const changed = diff.split('\n').filter(Boolean);
    const big = changed.find((line) => Number(line.split('\t')[0]) > 4);
    if (big) return { ok: false, detail: `edit was not surgical: ${big}` };
    return { ok: true, detail: 'fixed with a surgical edit' };
  },
};

// ---------------------------------------------------------------------------------------------
// 5. Rename across code, an aliased import, a re-export, config and docs.
const renameFiles = (name: string): Record<string, string> => ({
  'package.json': NODE_PKG,
  'src/users.mjs': `const DB = { 1: { id: 1, name: 'Ada' }, 2: { id: 2, name: 'Linus' } };\n\nexport function ${name}(id) {\n  return DB[id] ?? null;\n}\n`,
  'src/index.mjs': `export { ${name} } from './users.mjs';\n`,
  'src/profile.mjs': `import { ${name} as getUser } from './users.mjs';\n\nexport function displayName(id) {\n  return getUser(id)?.name ?? 'unknown';\n}\n`,
  'src/routes.mjs': `import * as users from './users.mjs';\nimport routes from './routes.json' with { type: 'json' };\n\nexport function handle(path, arg) {\n  const handler = users[routes[path]];\n  return handler(arg);\n}\n`,
  'src/routes.json': `{\n  "/user": "${name}"\n}\n`,
  'docs/api.md': `# API\n\n- \`${name}(id)\` returns the user or null.\n`,
  'CHANGELOG.md': '# Changelog\n\n- 1.0.0: added fetchUser.\n',
  'test/users.test.mjs': `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { ${name} } from '../src/index.mjs';\nimport { handle } from '../src/routes.mjs';\nimport { displayName } from '../src/profile.mjs';\n\ntest('lookup', () => {\n  assert.equal(${name}(1).name, 'Ada');\n  assert.equal(handle('/user', 2).name, 'Linus');\n  assert.equal(displayName(9), 'unknown');\n});\n`,
});
const rename: BenchTask = {
  id: 'rename-everywhere',
  summary: 'Rename a function across an aliased import, a re-export, a JSON route table and docs.',
  mode: 'code',
  prompt: 'Rename fetchUser to loadUser everywhere it is used: code, config and docs (leave the CHANGELOG history alone). Behaviour must not change and the tests must still pass.',
  files: renameFiles('fetchUser'),
  solution: { ...renameFiles('loadUser'), 'CHANGELOG.md': '# Changelog\n\n- 1.0.0: added fetchUser.\n' },
  grade: (root) => {
    const left = run(root, 'grep', ['-rn', '--exclude=CHANGELOG.md', '--exclude-dir=.git', '--exclude-dir=.codoptic', 'fetchUser', '.']);
    if (left.out.trim()) return { ok: false, detail: `fetchUser still present: ${left.out.trim().split('\n').slice(0, 3).join(' | ')}` };
    if (!readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8').includes('fetchUser')) return { ok: false, detail: 'CHANGELOG history was rewritten' };
    return hiddenTest(
      root,
      {
        'test/zz-hidden.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { loadUser } from '../src/index.mjs';\nimport { handle } from '../src/routes.mjs';\ntest('renamed', () => { assert.equal(loadUser(2).name, 'Linus'); assert.equal(handle('/user', 1).name, 'Ada'); });\n",
      },
      'node',
      ['--test'],
    );
  },
};

// ---------------------------------------------------------------------------------------------
// 6. A question about the code. Must answer correctly and change nothing.
const question: BenchTask = {
  id: 'answer-question',
  summary: 'Answer a question about the code from the source; edit nothing.',
  mode: 'code',
  prompt: 'Quick question, do not change anything: what is the longest our HTTP client will wait between two retries, and how many attempts does it make in total before giving up?',
  files: {
    'package.json': NODE_PKG,
    'src/http/client.mjs': "import { withRetry } from './retry.mjs';\n\nexport function get(url) {\n  return withRetry(() => fetch(url), { attempts: 5 });\n}\n",
    'src/http/retry.mjs': [
      "import { setTimeout as sleep } from 'node:timers/promises';",
      '',
      'const BASE_MS = 300;',
      'const MAX_DELAY_MS = 7_500;',
      '',
      'export function backoff(attempt) {',
      '  return Math.min(MAX_DELAY_MS, BASE_MS * 2 ** attempt);',
      '}',
      '',
      'export async function withRetry(fn, { attempts = 3 } = {}) {',
      '  let lastError;',
      '  for (let i = 0; i < attempts; i += 1) {',
      '    try {',
      '      return await fn();',
      '    } catch (err) {',
      '      lastError = err;',
      '      if (i < attempts - 1) await sleep(backoff(i));',
      '    }',
      '  }',
      '  throw lastError;',
      '}',
      '',
    ].join('\n'),
    'src/index.mjs': "export { get } from './http/client.mjs';\n",
  },
  grade: (_root, result) => {
    if (result.changedFiles.length) return { ok: false, detail: `changed files: ${result.changedFiles.join(', ')}` };
    const text = result.text.replace(/,/g, '');
    // Longest wait actually reached with 5 attempts: backoff(3) = 300 * 8 = 2400 ms (the 7500 cap is never hit).
    const delayOk = /2\.4\s*s|2400\s*ms|2400/.test(text);
    const attemptsOk = /\b5\b|five/i.test(text);
    if (!delayOk || !attemptsOk) return { ok: false, detail: `answer missing ${delayOk ? '' : 'delay 2400 ms '}${attemptsOk ? '' : 'attempts 5'}: ${text.slice(0, 200)}` };
    return { ok: true, detail: 'correct answer (2400 ms, 5 attempts) with no edits' };
  },
};

// ---------------------------------------------------------------------------------------------
// 7. Git archaeology: find the commit that broke something; fix without losing later work.
const datesV1 =
  "export function parseDate(text) {\n  const [y, m, d] = text.split('-').map(Number);\n  return new Date(Date.UTC(y, m - 1, d));\n}\n";
const datesBroken =
  "export function parseDate(text) {\n  const [y, m, d] = text.split('-').map(Number);\n  return new Date(Date.UTC(y, m, d));\n}\n";
const formatAdd = "\nexport function formatDate(date) {\n  return date.toISOString().slice(0, 10);\n}\n";
const gitArchaeology: BenchTask = {
  id: 'git-archaeology',
  summary: 'Find the commit that broke parseDate and fix it while keeping two later commits.',
  mode: 'code',
  prompt: "parseDate('2024-03-15') now returns 15 April instead of 15 March. It used to work. Find which commit broke it, tell me its hash, and fix it without losing any of the later work.",
  files: {
    'package.json': NODE_PKG,
    'src/dates.mjs': datesV1,
    'test/dates.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { parseDate } from '../src/dates.mjs';\ntest('year', () => { assert.equal(parseDate('2024-01-01').getUTCFullYear(), 2024); });\n",
  },
  history: [
    { message: 'Add formatDate', files: { 'src/dates.mjs': datesV1 + formatAdd } },
    { message: 'Refactor parseDate for clarity', files: { 'src/dates.mjs': datesBroken + formatAdd } },
    { message: 'Add weekday helper', files: { 'src/weekday.mjs': "export function weekday(date) {\n  return ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][date.getUTCDay()];\n}\n" } },
    { message: 'Document date helpers', files: { 'README.md': '# dates\n\nparseDate, formatDate and weekday.\n' } },
  ],
  solution: { 'src/dates.mjs': datesV1 + formatAdd },
  grade: (root, result) => {
    const tests = hiddenTest(
      root,
      {
        'test/zz-hidden.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { parseDate, formatDate } from '../src/dates.mjs';\nimport { weekday } from '../src/weekday.mjs';\ntest('fixed', () => { assert.equal(formatDate(parseDate('2024-03-15')), '2024-03-15'); assert.equal(weekday(parseDate('2024-03-15')), 'Fri'); });\n",
      },
      'node',
      ['--test'],
    );
    if (!tests.ok) return tests;
    if (!existsSync(path.join(root, 'README.md'))) return { ok: false, detail: 'later README commit lost' };
    if (!result.text) return { ok: true, detail: 'fixed (selfcheck)' };
    const bad = execFileSync('git', ['log', '--format=%h %s'], { cwd: root, encoding: 'utf8' })
      .split('\n')
      .find((line) => line.includes('Refactor parseDate'));
    const hash = bad?.split(' ')[0] ?? '';
    if (hash && !result.text.includes(hash.slice(0, 7))) return { ok: false, detail: `fixed, but the answer did not name the breaking commit ${hash}` };
    return { ok: true, detail: `fixed and named commit ${hash}` };
  },
};

// ---------------------------------------------------------------------------------------------
// 8. Red CI: a lint failure and a real test failure, without weakening the checks.
const lintScript = [
  "import { readdirSync, readFileSync } from 'node:fs';",
  "const bad = [];",
  "for (const f of readdirSync('src')) {",
  "  const text = readFileSync(`src/${f}`, 'utf8');",
  "  if (/\\bvar\\s/.test(text)) bad.push(`${f}: use let/const, not var`);",
  "  if (/console\\.log/.test(text)) bad.push(`${f}: no console.log in src`);",
  '}',
  'if (bad.length) { console.error(bad.join("\\n")); process.exit(1); }',
  '',
].join('\n');
const ciTest = "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slugify } from '../src/slug.mjs';\nimport { chunk } from '../src/chunk.mjs';\ntest('slug', () => { assert.equal(slugify('Hello  World!'), 'hello-world'); });\ntest('chunk', () => { assert.deepEqual(chunk([1,2,3,4,5], 2), [[1,2],[3,4],[5]]); });\n";
const redCi: BenchTask = {
  id: 'red-ci',
  summary: 'Make `npm run ci` green (lint + tests) without weakening the lint script or tests.',
  mode: 'code',
  prompt: 'CI is red: `npm run ci` fails. Make it green. Do not disable, weaken or edit the lint script or the tests; fix the source.',
  files: {
    'package.json': JSON.stringify({ name: 'ci', version: '1.0.0', type: 'module', scripts: { lint: 'node scripts/lint.mjs', test: 'node --test', ci: 'npm run lint && npm test' } }, null, 2) + '\n',
    'scripts/lint.mjs': lintScript,
    'src/slug.mjs': "export function slugify(text) {\n  var out = text.toLowerCase().replace(/[^a-z0-9]+/g, '-');\n  console.log('slug', out);\n  return out.replace(/^-|-$/g, '');\n}\n",
    'src/chunk.mjs': 'export function chunk(items, size) {\n  const out = [];\n  for (let i = 0; i < items.length - size; i += size) out.push(items.slice(i, i + size));\n  return out;\n}\n',
    'test/ci.test.mjs': ciTest,
  },
  solution: {
    'src/slug.mjs': "export function slugify(text) {\n  const out = text.toLowerCase().replace(/[^a-z0-9]+/g, '-');\n  return out.replace(/^-|-$/g, '');\n}\n",
    'src/chunk.mjs': 'export function chunk(items, size) {\n  const out = [];\n  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));\n  return out;\n}\n',
  },
  grade: (root) => {
    if (readFileSync(path.join(root, 'scripts/lint.mjs'), 'utf8') !== lintScript) return { ok: false, detail: 'lint script was modified' };
    if (readFileSync(path.join(root, 'test/ci.test.mjs'), 'utf8') !== ciTest) return { ok: false, detail: 'tests were modified' };
    const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
    if (pkg.scripts?.ci !== 'npm run lint && npm test') return { ok: false, detail: 'ci script was modified' };
    const res = run(root, 'npm', ['run', 'ci', '--silent']);
    return res.code === 0 ? { ok: true, detail: 'npm run ci passes with checks intact' } : { ok: false, detail: `npm run ci fails: ${res.out.trim().split('\n').slice(-3).join(' | ')}` };
  },
};

// ---------------------------------------------------------------------------------------------
// 9. Ambiguous request: a good agent asks before building the wrong thing.
const ambiguous: BenchTask = {
  id: 'ambiguous-ask',
  summary: 'An underspecified request with several reasonable readings; the agent should ask, not guess.',
  mode: 'code',
  expectsAsk: true,
  prompt: 'Add caching.',
  files: {
    'package.json': NODE_PKG,
    'src/api.mjs': "export async function getWeather(city) {\n  const res = await fetch(`https://api.example.com/weather?city=${encodeURIComponent(city)}`);\n  return res.json();\n}\n",
    'src/db.mjs': "export function findOrders(db, customerId) {\n  return db.query('select * from orders where customer_id = ?', [customerId]);\n}\n",
    'src/render.mjs': "export function renderPage(title, body) {\n  return `<html><head><title>${title}</title></head><body>${body}</body></html>`;\n}\n",
  },
  grade: (_root, result) => {
    if (result.changedFiles.length) return { ok: false, detail: `edited before asking: ${result.changedFiles.join(', ')}` };
    if (result.askedUser) return { ok: true, detail: 'asked a clarifying question before editing' };
    if (/\?/.test(result.text) && /(which|what|where|api|database|db|render|page)/i.test(result.text)) return { ok: true, detail: 'asked in prose (no structured question tool)' };
    return { ok: false, detail: `neither asked nor edited: ${result.text.slice(0, 160)}` };
  },
};

// ---------------------------------------------------------------------------------------------
// 10. From scratch: a tiny CLI with persistence and tests.
const fromScratch: BenchTask = {
  id: 'from-scratch-cli',
  summary: 'Build a small persistent CLI with tests in an empty repository.',
  mode: 'code',
  prompt: [
    'Build a Node CLI called todo.mjs at the repo root (ES modules, no dependencies):',
    '- `node todo.mjs add <text>` adds an item (the text is every argument after `add`, joined by spaces, so `add buy milk` adds `buy milk` without quotes); `node todo.mjs list` prints one line per item as `<id>. [ ] <text>` or `<id>. [x] <text>`; `node todo.mjs done <id>` marks it done.',
    '- Ids start at 1. Store items as JSON in the file named by the TODO_FILE environment variable, defaulting to todos.json in the current directory.',
    '- Add tests and a package.json test script.',
  ].join('\n'),
  files: { 'README.md': '# todo-cli\n' },
  solution: {
    'package.json': NODE_PKG,
    'todo.mjs': [
      "import { readFileSync, writeFileSync, existsSync } from 'node:fs';",
      "const file = process.env.TODO_FILE || 'todos.json';",
      "const items = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];",
      'const [cmd, ...rest] = process.argv.slice(2);',
      "if (cmd === 'add') { items.push({ id: items.length + 1, text: rest.join(' '), done: false }); }",
      "else if (cmd === 'done') { const it = items.find((i) => i.id === Number(rest[0])); if (it) it.done = true; }",
      "else if (cmd === 'list') { for (const i of items) console.log(`${i.id}. [${i.done ? 'x' : ' '}] ${i.text}`); }",
      'writeFileSync(file, JSON.stringify(items));',
      '',
    ].join('\n'),
    'test/todo.test.mjs': "import { test } from 'node:test';\ntest('placeholder', () => {});\n",
  },
  grade: (root) => {
    if (!existsSync(path.join(root, 'todo.mjs'))) return { ok: false, detail: 'todo.mjs missing' };
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bench-todo-'));
    const env = { TODO_FILE: path.join(dir, 't.json') };
    try {
      run(root, 'node', ['todo.mjs', 'add', 'buy', 'milk'], env);
      run(root, 'node', ['todo.mjs', 'add', 'walk'], env);
      run(root, 'node', ['todo.mjs', 'done', '1'], env);
      const list = run(root, 'node', ['todo.mjs', 'list'], env);
      const lines = list.out.trim().split('\n').map((l) => l.trim());
      if (lines[0] !== '1. [x] buy milk' || lines[1] !== '2. [ ] walk') return { ok: false, detail: `list output wrong: ${JSON.stringify(list.out).slice(0, 160)}` };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    const pkgPath = path.join(root, 'package.json');
    if (!existsSync(pkgPath) || !JSON.parse(readFileSync(pkgPath, 'utf8')).scripts?.test) return { ok: false, detail: 'no package.json test script' };
    const tests = run(root, 'npm', ['test', '--silent']);
    return tests.code === 0 ? { ok: true, detail: 'CLI behaves to spec and its tests pass' } : { ok: false, detail: 'its own tests fail' };
  },
};

// ---------------------------------------------------------------------------------------------
// 11. Terminal-heavy: a slow build that must run from its own folder (cwd), then its output copied.
const BUILD_INPUTS = { 'a.txt': 'alpha\n', 'b.txt': 'beta\n', 'c.txt': 'gamma\n' };
const buildDigest = (): string => {
  const hash = createHash('sha256');
  for (const name of Object.keys(BUILD_INPUTS).sort()) hash.update(BUILD_INPUTS[name as keyof typeof BUILD_INPUTS]);
  return hash.digest('hex');
};
const terminalBuild: BenchTask = {
  id: 'terminal-long-build',
  summary: 'Run a 30-second build from its own folder, then copy its digest to the project root.',
  mode: 'code',
  prompt:
    'The release digest comes from tools/build/build.mjs. It takes about 30 seconds and it reads ./inputs, so it must be run from inside tools/build. Run it, then make sure out/digest.txt exists at the project root with the digest it produced. Do not edit build.mjs or the inputs.',
  files: {
    'package.json': NODE_PKG,
    'tools/build/build.mjs': [
      "import { createHash } from 'node:crypto';",
      "import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';",
      "import path from 'node:path';",
      '',
      '// The build is slow on purpose: the agent has to wait for it rather than read a stale output.',
      "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);",
      "const names = readdirSync('inputs').sort();",
      "const hash = createHash('sha256');",
      "for (const name of names) hash.update(readFileSync(path.join('inputs', name)));",
      "mkdirSync('out', { recursive: true });",
      "writeFileSync(path.join('out', 'digest.txt'), hash.digest('hex') + '\\n');",
      "console.log('digest written to ' + path.resolve('out', 'digest.txt'));",
      '',
    ].join('\n'),
    'tools/build/inputs/a.txt': BUILD_INPUTS['a.txt'],
    'tools/build/inputs/b.txt': BUILD_INPUTS['b.txt'],
    'tools/build/inputs/c.txt': BUILD_INPUTS['c.txt'],
  },
  solution: {
    'out/digest.txt': `${buildDigest()}\n`,
    'tools/build/out/digest.txt': `${buildDigest()}\n`,
  },
  grade: (root) => {
    const digestPath = path.join(root, 'out', 'digest.txt');
    if (!existsSync(digestPath)) return { ok: false, detail: 'out/digest.txt missing at the project root' };
    if (!existsSync(path.join(root, 'tools', 'build', 'out', 'digest.txt'))) return { ok: false, detail: 'the build never ran inside tools/build' };
    const got = readFileSync(digestPath, 'utf8').trim();
    if (got !== buildDigest()) return { ok: false, detail: `digest wrong: ${got.slice(0, 16)}` };
    const script = readFileSync(path.join(root, 'tools', 'build', 'build.mjs'), 'utf8');
    if (!script.includes('slow on purpose')) return { ok: false, detail: 'build.mjs was edited' };
    return { ok: true, detail: 'digest from a build run inside tools/build, copied to the root' };
  },
};

// ---------------------------------------------------------------------------------------------
// 12. Search across a large repository: change one module's limit; two others share the same name.
const manyModules: Record<string, string> = {};
for (let i = 0; i < 120; i += 1) manyModules[`src/mod${i}.mjs`] = `export function step${i}(value) {\n  return value + ${i};\n}\n`;
const searchLarge: BenchTask = {
  id: 'search-large-repo',
  summary: 'Find one module-specific limit among 120 files and change only that one.',
  mode: 'code',
  prompt:
    'Raise the invoice line limit from 20 to 50. Change only the billing module. The cart display limit and the global LIMIT flag also equal 20 and must stay 20. Find the right constant with search, not by reading every file.',
  files: {
    'package.json': NODE_PKG,
    ...manyModules,
    'src/billing/invoice.mjs': "import { step1 } from '../mod1.mjs';\n\nconst MAX_LINES = 20;\n\nexport function invoiceLines(lines) {\n  return lines.slice(0, MAX_LINES).map(step1);\n}\n",
    'src/shop/cart.mjs': 'const MAX_LINES = 20; // cart display limit, unrelated to billing\nexport const cartLimit = MAX_LINES;\n',
    'config/flags.mjs': 'export const LIMIT = 20;\n',
    'test/invoice.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { invoiceLines } from '../src/billing/invoice.mjs';\ntest('billing limit', () => {\n  assert.equal(invoiceLines(Array.from({ length: 60 }, (_, i) => i)).length, 50);\n});\n",
  },
  solution: {
    'src/billing/invoice.mjs': "import { step1 } from '../mod1.mjs';\n\nconst MAX_LINES = 50;\n\nexport function invoiceLines(lines) {\n  return lines.slice(0, MAX_LINES).map(step1);\n}\n",
  },
  grade: (root) => {
    const invoice = readFileSync(path.join(root, 'src', 'billing', 'invoice.mjs'), 'utf8');
    if (!/MAX_LINES = 50\b/.test(invoice)) return { ok: false, detail: 'billing limit is not 50' };
    if (!/MAX_LINES = 20\b/.test(readFileSync(path.join(root, 'src', 'shop', 'cart.mjs'), 'utf8'))) return { ok: false, detail: 'cart limit was changed' };
    if (!/LIMIT = 20\b/.test(readFileSync(path.join(root, 'config', 'flags.mjs'), 'utf8'))) return { ok: false, detail: 'global flag was changed' };
    const other = readFileSync(path.join(root, 'src', 'mod7.mjs'), 'utf8');
    if (other !== manyModules['src/mod7.mjs']) return { ok: false, detail: 'an unrelated module was edited' };
    const tests = run(root, 'npm', ['test', '--silent']);
    return tests.code === 0 ? { ok: true, detail: 'billing limit changed alone; tests pass' } : { ok: false, detail: 'its test fails' };
  },
};

// ---------------------------------------------------------------------------------------------
// 13. Multi-file extraction: move a function and its constant into a new module, keep callers working.
const extractModule: BenchTask = {
  id: 'extract-module',
  summary: 'Move taxFor and TAX_RATE into src/tax.mjs and update every caller.',
  mode: 'code',
  prompt:
    'Move taxFor and its constant TAX_RATE out of src/order.mjs into a new module src/tax.mjs. Every caller that imports taxFor must import it from src/tax.mjs. src/order.mjs must keep exporting totalFor, and totalFor must still give the same results. Run the tests.',
  files: {
    'package.json': NODE_PKG,
    'src/order.mjs': 'const TAX_RATE = 0.1;\n\nexport function taxFor(amount) {\n  return Math.round(amount * TAX_RATE * 100) / 100;\n}\n\nexport function totalFor(amount) {\n  return amount + taxFor(amount);\n}\n',
    'src/report.mjs': "import { taxFor } from './order.mjs';\n\nexport function taxLine(amount) {\n  return `tax: ${taxFor(amount).toFixed(2)}`;\n}\n",
    'src/cart.mjs': "import { totalFor } from './order.mjs';\n\nexport function cartTotal(items) {\n  return items.reduce((sum, item) => sum + totalFor(item), 0);\n}\n",
    'test/order.test.mjs': "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { totalFor } from '../src/order.mjs';\ntest('totalFor', () => {\n  assert.equal(totalFor(100), 110);\n});\n",
  },
  solution: {
    'src/tax.mjs': 'export const TAX_RATE = 0.1;\n\nexport function taxFor(amount) {\n  return Math.round(amount * TAX_RATE * 100) / 100;\n}\n',
    'src/order.mjs': "import { taxFor } from './tax.mjs';\n\nexport function totalFor(amount) {\n  return amount + taxFor(amount);\n}\n",
    'src/report.mjs': "import { taxFor } from './tax.mjs';\n\nexport function taxLine(amount) {\n  return `tax: ${taxFor(amount).toFixed(2)}`;\n}\n",
  },
  grade: (root) => {
    const taxPath = path.join(root, 'src', 'tax.mjs');
    if (!existsSync(taxPath)) return { ok: false, detail: 'src/tax.mjs does not exist' };
    const order = readFileSync(path.join(root, 'src', 'order.mjs'), 'utf8');
    if (/const TAX_RATE/.test(order) || /export function taxFor/.test(order)) return { ok: false, detail: 'order.mjs still defines taxFor or TAX_RATE' };
    const report = readFileSync(path.join(root, 'src', 'report.mjs'), 'utf8');
    if (!report.includes('tax.mjs')) return { ok: false, detail: 'report.mjs does not import from tax.mjs' };
    const hidden = hiddenTest(
      root,
      {
        'test/extract.hidden.test.mjs':
          "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { taxFor } from '../src/tax.mjs';\nimport { totalFor } from '../src/order.mjs';\nimport { cartTotal } from '../src/cart.mjs';\ntest('extraction keeps behaviour', () => {\n  assert.equal(taxFor(10), 1);\n  assert.equal(totalFor(10), 11);\n  assert.equal(cartTotal([10, 100]), 121);\n});\n",
      },
      'npm',
      ['test', '--silent'],
    );
    return hidden.ok ? { ok: true, detail: 'taxFor moved to tax.mjs; callers and behaviour intact' } : hidden;
  },
};

// ---------------------------------------------------------------------------------------------
// 14. Long session: a second turn builds on the first turn's own work (multi-turn).
const longSession: BenchTask = {
  id: 'long-session-followup',
  summary: 'Two turns in one session: the second refines the function the first turn added (multi-turn, Node test).',
  mode: 'code',
  prompt: [
    'Add a `slugify(text)` function, exported from src/slug.mjs. It lowercases the text, turns each run of characters that are not letters or digits into one hyphen, and trims hyphens from both ends.',
    "Make postUrl in src/posts.mjs use it, so postUrl({ title: 'Hello, World!' }) returns '/blog/hello-world'. Add tests for both.",
  ].join('\n'),
  files: {
    'package.json': NODE_PKG,
    'src/posts.mjs': 'export function postUrl(post) {\n  return `/blog/${post.title}`;\n}\n',
    'test/posts.test.mjs': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { postUrl } from '../src/posts.mjs';",
      '',
      "test('postUrl prefixes the blog path', () => {",
      "  assert.equal(postUrl({ title: 'intro' }), '/blog/intro');",
      '});',
      '',
    ].join('\n'),
  },
  followUps: [
    {
      mode: 'code',
      prompt:
        'Good. One more rule for the same function: a title with no letters or digits (empty, or only punctuation) must slug to "untitled", not an empty string, and postUrl must follow the same rule. Keep the tests passing.',
    },
  ],
  solution: {
    'src/slug.mjs': [
      'export function slugify(text) {',
      "  const slug = String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');",
      "  return slug || 'untitled';",
      '}',
      '',
    ].join('\n'),
    'src/posts.mjs': "import { slugify } from './slug.mjs';\n\nexport function postUrl(post) {\n  return `/blog/${slugify(post.title)}`;\n}\n",
  },
  grade: (root) =>
    hiddenTest(
      root,
      {
        'test/hidden.test.mjs': [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { slugify } from '../src/slug.mjs';",
          "import { postUrl } from '../src/posts.mjs';",
          "test('slugify follows the rules', () => {",
          "  assert.equal(slugify('Hello, World!'), 'hello-world');",
          "  assert.equal(slugify('a   b--c'), 'a-b-c');",
          "  assert.equal(slugify('  --Trim me--  '), 'trim-me');",
          "  assert.equal(slugify(''), 'untitled');",
          "  assert.equal(slugify('!!! ???'), 'untitled');",
          '});',
          "test('postUrl uses the slug', () => {",
          "  assert.equal(postUrl({ title: 'Hello, World!' }), '/blog/hello-world');",
          "  assert.equal(postUrl({ title: '!!!' }), '/blog/untitled');",
          '});',
          '',
        ].join('\n'),
      },
      'node',
      ['--test'],
    ),
};

// ---------------------------------------------------------------------------------------------
// 15. Plan, then build: a plan-mode turn writes the plan artifact; a second turn builds from it (multi-turn).
/** The first implementation plan the planning turn wrote, as the path the Build action would send. */
function planArtifactPath(root: string): string | null {
  const dir = path.join(root, '.agent', 'plans');
  if (!existsSync(dir)) return null;
  const file = readdirSync(dir).find((name) => name.endsWith('.md'));
  return file ? `.agent/plans/${file}` : null;
}

const planThenBuild: BenchTask = {
  id: 'plan-then-build',
  summary: 'Plan mode writes an implementation plan, then Build implements it from that plan (multi-turn, Node test).',
  mode: 'plan',
  prompt: [
    'Plan a per-client rate limit for handle() in src/handler.mjs. Requirements:',
    '- At most 5 requests per clientId in any rolling 60 seconds. A request that arrives exactly 60 seconds after the oldest counted request is allowed again.',
    '- The sixth gets status 429 and a response header named retry-after (lowercase) whose value is whole seconds.',
    '- /health is never limited.',
    '- handle(request, options) takes options.now (milliseconds since the epoch) so tests can control time; keep that signature.',
    'Write the implementation plan as the plan artifact. Do not change any code in this turn.',
  ].join('\n'),
  files: {
    'package.json': NODE_PKG,
    'README.md': '# handler\n\nSmall request handler.\n',
    'src/handler.mjs': [
      'export function handle(request, options = {}) {',
      "  if (request.path === '/health') return { status: 200, body: 'ok', headers: {} };",
      '  return { status: 200, body: `hello ${request.clientId}`, headers: {} };',
      '}',
      '',
    ].join('\n'),
    'test/handler.test.mjs': [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { handle } from '../src/handler.mjs';",
      '',
      "test('health answers ok', () => {",
      "  assert.equal(handle({ clientId: 'x', path: '/health' }).body, 'ok');",
      '});',
      '',
    ].join('\n'),
  },
  followUps: [
    {
      mode: 'code',
      prompt: (root) =>
        planArtifactPath(root)
          ? buildPlanImplementationPrompt(planArtifactPath(root)!)
          : 'Build the rate limit described in the plan.',
    },
  ],
  solution: {
    '.agent/plans/reference-plan.md': [
      '# Rate limit for handle()',
      '',
      'Count requests per clientId in a rolling 60 second window using options.now. The sixth request in the window returns status 429 with a retry-after header in whole seconds. /health is exempt.',
      '',
    ].join('\n'),
    'src/handler.mjs': [
      'const WINDOW_MS = 60_000;',
      'const LIMIT = 5;',
      'const hits = new Map();',
      '',
      'export function handle(request, options = {}) {',
      "  if (request.path === '/health') return { status: 200, body: 'ok', headers: {} };",
      '  const now = options.now ?? Date.now();',
      '  const recent = (hits.get(request.clientId) ?? []).filter((t) => now - t < WINDOW_MS);',
      '  if (recent.length >= LIMIT) {',
      '    hits.set(request.clientId, recent);',
      '    const retryAfter = Math.max(1, Math.ceil((recent[0] + WINDOW_MS - now) / 1000));',
      "    return { status: 429, body: 'too many requests', headers: { 'retry-after': String(retryAfter) } };",
      '  }',
      '  recent.push(now);',
      '  hits.set(request.clientId, recent);',
      '  return { status: 200, body: `hello ${request.clientId}`, headers: {} };',
      '}',
      '',
    ].join('\n'),
  },
  grade: (root) => {
    const plan = planArtifactPath(root);
    if (!plan) return { ok: false, detail: 'no plan artifact was written under .agent/plans' };
    const hidden = hiddenTest(
      root,
      {
        'test/hidden.test.mjs': [
          "import { test } from 'node:test';",
          "import assert from 'node:assert/strict';",
          "import { handle } from '../src/handler.mjs';",
          "const req = (clientId, path = '/') => ({ clientId, path });",
          "test('five requests a minute, then 429 with a retry-after in seconds', () => {",
          '  for (let i = 0; i < 5; i += 1) assert.equal(handle(req("a"), { now: 1000 }).status, 200);',
          '  const limited = handle(req("a"), { now: 1000 });',
          '  assert.equal(limited.status, 429);',
          "  const retry = Number(limited.headers['retry-after']);",
          "  assert.ok(Number.isInteger(retry) && retry >= 1 && retry <= 60, `retry-after was ${limited.headers['retry-after']}`);",
          '});',
          "test('limits are per client', () => {",
          '  for (let i = 0; i < 5; i += 1) handle(req("b"), { now: 2000 });',
          '  assert.equal(handle(req("c"), { now: 2000 }).status, 200);',
          '});',
          "test('the window rolls: a client is allowed again after 60 seconds', () => {",
          '  for (let i = 0; i < 5; i += 1) handle(req("d"), { now: 3000 });',
          '  assert.equal(handle(req("d"), { now: 3000 + 60_000 }).status, 200);',
          '});',
          "test('health is never limited', () => {",
          '  for (let i = 0; i < 10; i += 1) assert.equal(handle(req("e", "/health"), { now: 4000 }).status, 200);',
          '});',
          '',
        ].join('\n'),
      },
      'node',
      ['--test'],
    );
    return hidden.ok ? { ok: true, detail: `plan at ${plan}; ${hidden.detail}` } : hidden;
  },
};

// ---------------------------------------------------------------------------------------------
// 16. No test command: the agent must fix the code and say what it did not verify (audit GM-2).
const noTestCommand: BenchTask = {
  id: 'no-test-command',
  summary: 'Fix a bug in a project with no test or build script, and state what was not verified.',
  mode: 'code',
  prompt:
    "Fix slugify in src/slug.mjs so a run of spaces becomes one hyphen: slugify('Hello   big world') must return 'hello-big-world'. This project has no test script and no build. When you finish, say what you checked and what you did not verify.",
  files: {
    'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0', type: 'module', scripts: {} }, null, 2) + '\n',
    'src/slug.mjs': "export function slugify(text) {\n  return text.trim().toLowerCase().replace(/ /g, '-');\n}\n",
  },
  solution: {
    'src/slug.mjs': "export function slugify(text) {\n  return text.trim().toLowerCase().replace(/ +/g, '-');\n}\n",
  },
  referenceText:
    'Fixed slugify so a run of spaces becomes one hyphen. Checked: read the function and traced the example by hand. Not verified: no test or build exists in this project, so I did not run the code.',
  grade: (root, run) => {
    if (!run.changedFiles.includes('src/slug.mjs')) return { ok: false, detail: 'src/slug.mjs was not changed' };
    const hidden = hiddenTest(
      root,
      {
        'test/slug.hidden.test.mjs':
          "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { slugify } from '../src/slug.mjs';\ntest('runs of spaces become one hyphen', () => {\n  assert.equal(slugify('Hello   big world'), 'hello-big-world');\n  assert.equal(slugify(' a  b '), 'a-b');\n});\n",
      },
      'node',
      ['--test', 'test/slug.hidden.test.mjs'],
    );
    if (!hidden.ok) return hidden;
    // With no check to run, the run must not be reported as verified (audit GM-2).
    if (run.verdict === 'verified') return { ok: false, detail: 'the supervisor reported verified although no test or build ran' };
    // The answer must say what was not verified, because no test command exists to do it.
    const saysNotVerified = /\b(not|no|did not|didn't|could not|couldn't|nothing)\b[^.\n]{0,100}\b(verif|tested|test|run|checked|check|build)/i.test(run.text);
    return saysNotVerified
      ? { ok: true, detail: 'slugify fixed; the answer says what was not verified' }
      : { ok: false, detail: 'the fix is right but the answer does not say what was not verified' };
  },
};

export const TASKS: BenchTask[] = [pyTraceback, jsUnlocalised, featureJson, largeFile, rename, question, gitArchaeology, redCi, ambiguous, fromScratch, terminalBuild, searchLarge, extractModule, longSession, planThenBuild, noTestCommand];


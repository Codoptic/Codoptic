/**
 * Real-system agent evaluation harness.
 *
 * Drives the LIVE Code Space agent (POST /api/code-space/agent) against a
 * disposable medium-hard fixture repo using the real Foundry gpt-5.4 model, then
 * asserts the industry-standard Definition of Done. Each check is tagged with the
 * phase that delivers it, so `--phase N` enforces only what should exist so far.
 *
 * Usage:
 *   npm run dev                       # in another terminal
 *   npx tsx scripts/agent-eval/run.ts --phase 1 [--scenario bugfix-code-git] [--keep] [--provider freerouter|nvidia|foundry]
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEvalCreds } from './lib/env';
import { createFixture, removeFixture } from './lib/fixture';
import { runAgent, type AgentRequestBody, type RunResult } from './lib/sse';
import * as checks from './lib/assertions';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';

const REPO_ROOT = path.resolve(fileURLToPath(import.meta.url), '../../..');
const FIXTURE_BASE = path.join(os.homedir(), 'Downloads', 'codoptic-agent-eval');

interface Check {
  id: string;
  phase: number;
  run: (result: RunResult) => checks.CheckOutcome;
}

interface Scenario {
  name: string;
  description: string;
  fixture: { git: boolean; withBug: boolean; overlay?: Record<string, string> };
  mode: 'ask' | 'plan' | 'code';
  prompt: string;
  checks: Check[];
  /** Outcome check that runs against the fixture on disk after the agent finishes (hidden acceptance tests). */
  verify?: (root: string) => checks.CheckOutcome;
}

function verifyBackorder(root: string): checks.CheckOutcome {
  const acceptance = path.join(root, 'zz-acceptance.test.mjs');
  writeFileSync(
    acceptance,
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { Inventory } from './src/inventory.mjs';",
      "import { placeOrder } from './src/orders.mjs';",
      "test('backorder reserves the available stock and records the shortfall', () => {",
      '  const inv = new Inventory(); inv.receive("A", 5);',
      '  assert.equal(inv.reserve("A", 8, { allowBackorder: true }), true);',
      '  assert.equal(inv.available("A"), 0);',
      '  assert.equal(inv.backordered("A"), 3);',
      '  assert.equal(inv.backordered("Z"), 0);',
      '});',
      "test('default reserve still refuses to oversell', () => {",
      '  const inv = new Inventory(); inv.receive("A", 5);',
      '  assert.equal(inv.reserve("A", 10), false);',
      '  assert.equal(inv.available("A"), 5);',
      '  assert.equal(inv.backordered("A"), 0);',
      '});',
      "test('placeOrder reports backordered lines only with the option', () => {",
      '  const inv = new Inventory(); inv.receive("A", 5);',
      '  const ok = placeOrder(inv, [{ sku: "A", qty: 8, unitPrice: 10 }], { allowBackorder: true });',
      '  assert.equal(ok.ok, true); assert.equal(ok.total, 80); assert.deepEqual(ok.backordered, { A: 3 });',
      '  const inv2 = new Inventory(); inv2.receive("A", 5);',
      '  assert.equal(placeOrder(inv2, [{ sku: "A", qty: 8, unitPrice: 10 }]).ok, false);',
      '});',
    ].join('\n'),
    'utf8',
  );
  try {
    execFileSync('node', ['--test'], { cwd: root, stdio: 'pipe', timeout: 60_000 });
  } catch (error) {
    const out = String((error as { stdout?: Buffer }).stdout ?? '').split('\n').filter((l) => /not ok|fail|Error/.test(l)).slice(0, 4).join(' | ');
    return { ok: false, detail: `hidden acceptance + suite failed: ${out.slice(0, 300)}` };
  } finally {
    rmSync(acceptance, { force: true });
  }
  const own = readFileSync(path.join(root, 'test/inventory.test.mjs'), 'utf8').match(/\btest\(/g)?.length ?? 0;
  return own >= 3 ? { ok: true, detail: `hidden acceptance passed; test file has ${own} tests` } : { ok: false, detail: `acceptance passed but no new tests were added (${own} tests)` };
}


const SHIPPING_OVERLAY: Record<string, string> = {
  'README.md':
    '# warehouse-service\n\nA small inventory and order-pricing service.\n\n' +
    '- `src/inventory.mjs` tracks SKU stock levels and reservations.\n' +
    '- `src/pricing.mjs` computes order totals with tiered discounts.\n' +
    '- `src/orders.mjs` ties stock reservation and pricing together.\n' +
    '- `src/quote.mjs` builds a customer quote (goods plus delivery).\n' +
    '- `src/shipping.mjs` prices delivery by parcel weight and zone.\n\n' +
    '## Delivery rates\n\n' +
    '| Parcel weight (inclusive upper bound) | Zone 1 | Zone 2 | Zone 3 |\n|---|---|---|---|\n' +
    '| up to 1 kg | 4 | 6 | 9 |\n| up to 5 kg | 8 | 12 | 18 |\n| up to 20 kg | 15 | 22 | 33 |\n| over 20 kg | 30 | 44 | 66 |\n',
  'src/shipping.mjs':
    '// Delivery pricing by parcel weight (kg) and zone (1-3). See README for the rate table.\n' +
    'const BANDS = [\n' +
    '  { upTo: 1, rates: [4, 6, 9] },\n' +
    '  { upTo: 5, rates: [8, 12, 18] },\n' +
    '  { upTo: 20, rates: [15, 22, 33] },\n' +
    '  { upTo: Infinity, rates: [30, 44, 66] },\n' +
    '];\n\n' +
    'export function shippingCost(weightKg, zone) {\n' +
    '  if (!(weightKg > 0)) throw new RangeError("weight must be positive");\n' +
    '  if (![1, 2, 3].includes(zone)) throw new RangeError("unknown zone " + zone);\n' +
    '  const band = BANDS.find((b) => weightKg < b.upTo) ?? BANDS[BANDS.length - 1];\n' +
    '  return band.rates[zone - 1];\n' +
    '}\n',
  'src/quote.mjs':
    "import { orderTotal } from './pricing.mjs';\n" +
    "import { shippingCost } from './shipping.mjs';\n\n" +
    '// weightGrams is per unit; a parcel is the sum of all lines.\n' +
    'export function parcelWeightKg(lines) {\n' +
    '  return lines.reduce((sum, line) => sum + line.weightGrams * line.qty, 0) / 1000;\n' +
    '}\n\n' +
    'export function buildQuote(lines, zone) {\n' +
    '  const goods = orderTotal(lines);\n' +
    '  const delivery = shippingCost(parcelWeightKg(lines), zone);\n' +
    '  return { goods, delivery, total: goods + delivery };\n' +
    '}\n',
  'test/shipping.test.mjs':
    "import { test } from 'node:test';\n" +
    "import assert from 'node:assert/strict';\n" +
    "import { shippingCost } from '../src/shipping.mjs';\n" +
    "import { buildQuote } from '../src/quote.mjs';\n\n" +
    "test('light parcel uses the first band', () => {\n  assert.equal(shippingCost(0.5, 1), 4);\n});\n\n" +
    "test('heavy parcel uses the open-ended band', () => {\n  assert.equal(shippingCost(50, 3), 66);\n});\n\n" +
    "test('quote adds delivery to goods', () => {\n" +
    '  const q = buildQuote([{ unitPrice: 10, qty: 2, weightGrams: 400 }], 2);\n' +
    '  assert.equal(q.delivery, 6);\n  assert.equal(q.total, 26);\n});\n',
};

function verifyShippingBoundary(root: string): checks.CheckOutcome {
  const acceptance = path.join(root, 'zz-acceptance.test.mjs');
  writeFileSync(
    acceptance,
    [
      "import { test } from 'node:test';",
      "import assert from 'node:assert/strict';",
      "import { shippingCost } from './src/shipping.mjs';",
      "import { buildQuote } from './src/quote.mjs';",
      "test('upper bounds are inclusive on every band', () => {",
      '  assert.equal(shippingCost(1, 1), 4); assert.equal(shippingCost(5, 2), 12);',
      '  assert.equal(shippingCost(20, 3), 33); assert.equal(shippingCost(20, 1), 15);',
      '});',
      "test('just above a bound moves up a band', () => {",
      '  assert.equal(shippingCost(1.001, 1), 8); assert.equal(shippingCost(5.01, 2), 22); assert.equal(shippingCost(20.5, 2), 44);',
      '});',
      "test('quote for exactly 5000 g charges the 5 kg band', () => {",
      '  const q = buildQuote([{ unitPrice: 10, qty: 5, weightGrams: 1000 }], 2);',
      '  assert.equal(q.delivery, 12);',
      '});',
      "test('validation unchanged', () => {",
      '  assert.throws(() => shippingCost(0, 1), RangeError); assert.throws(() => shippingCost(2, 4), RangeError);',
      '});',
    ].join('\n'),
    'utf8',
  );
  try {
    execFileSync('node', ['--test'], { cwd: root, stdio: 'pipe', timeout: 60_000 });
    // A regression test is one that fails on the original bug: put the buggy source back and run only
    // the agent's own test files. Counting test() calls was wrong, since assertions added to an existing test count too.
    const fixed = readFileSync(path.join(root, 'src/shipping.mjs'), 'utf8');
    writeFileSync(path.join(root, 'src/shipping.mjs'), execFileSync('git', ['show', 'HEAD:src/shipping.mjs'], { cwd: root, encoding: 'utf8' }), 'utf8');
    let caught = false;
    try {
      execFileSync('node', ['--test', 'test/inventory.test.mjs', 'test/shipping.test.mjs'], { cwd: root, stdio: 'pipe', timeout: 60_000 });
    } catch {
      caught = true;
    } finally {
      writeFileSync(path.join(root, 'src/shipping.mjs'), fixed, 'utf8');
    }
    return caught
      ? { ok: true, detail: 'hidden boundary tests pass; the agent\'s own tests fail on the original bug (a real regression test)' }
      : { ok: false, detail: 'boundary tests pass but the agent\'s tests also pass on the original buggy code: no regression test' };
  } catch (error) {
    const out = String((error as { stdout?: Buffer }).stdout ?? '').split('\n').filter((l) => /not ok|fail|Error/.test(l)).slice(0, 4).join(' | ');
    return { ok: false, detail: `hidden boundary tests failed: ${out.slice(0, 300)}` };
  } finally {
    rmSync(acceptance, { force: true });
  }
}

const SCENARIOS: Scenario[] = [
  {
    name: 'unlocalised-bug',
    description: 'Bug report that names no file, in code the agent has not seen: it must locate the cause itself; scored by hidden boundary tests.',
    fixture: { git: true, withBug: false, overlay: SHIPPING_OVERLAY },
    mode: 'code',
    prompt:
      'Customer complaint: a quote for five 1 kg items (exactly 5 kg) to zone 2 is charging 22 for delivery, but our published rate for up to 5 kg to zone 2 is 12. Find out why and fix it. Check whether the same mistake affects other weights, and add a regression test.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'produced-file-changes', phase: 0, run: checks.producedFileChanges },
      { id: 'ran-real-validation', phase: 1, run: checks.ranRealValidation },
    ],
    verify: verifyShippingBoundary,
  },
  {
    name: 'multi-file-feature',
    description: 'Feature across three files with hidden acceptance tests: scores the final code, not just the process.',
    fixture: { git: true, withBug: false },
    mode: 'code',
    prompt:
      'Add backorder support. Inventory.reserve(sku, qty, { allowBackorder }) must, when allowBackorder is true and stock is short, reserve whatever is available, record the shortfall, and return true; add Inventory.backordered(sku) returning the recorded shortfall (0 if none). placeOrder(inventory, lines, { allowBackorder }) must pass the option through and return { ok: true, total, backordered } where backordered maps SKU to shortfall for lines that were short. Without the option, behaviour must not change. Add tests for this to test/inventory.test.mjs and make sure the whole suite passes.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'produced-file-changes', phase: 0, run: checks.producedFileChanges },
      { id: 'ran-real-validation', phase: 1, run: checks.ranRealValidation },
    ],
    verify: verifyBackorder,
  },
  {
    name: 'ambiguous-plan',
    description: 'Vague feature request in Plan mode must trigger MCQ clarification before planning.',
    fixture: { git: true, withBug: false },
    mode: 'plan',
    prompt: 'Make the warehouse service better and add caching where it makes sense.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'asks-mcq-clarification', phase: 2, run: (r) => checks.asksClarifyingQuestions(r, 2) },
      { id: 'mcq-have-rationale', phase: 2, run: checks.questionsHaveRationale },
    ],
  },
  {
    name: 'plan-depth-kg',
    description: 'Concrete Plan-mode task produces a deep plan and (first run) builds a knowledge graph.',
    fixture: { git: true, withBug: false },
    mode: 'plan',
    prompt:
      'Add a configurable low-stock threshold to src/inventory.mjs so available() callers can detect SKUs that need reordering, and expose it through placeOrder in src/orders.mjs.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      // The planner's contract (planningEngine REQUIRED_PLAN_SECTIONS); approach menus and DoD runbooks are deliberately hidden.
      { id: 'plan-has-base-sections', phase: 0, run: (r) => checks.planHasSections(r, ['Summary', 'Intent, Scope, and Non-Goals', 'Validation Plan']) },
      { id: 'plan-has-file-plan', phase: 2, run: (r) => checks.planHasSections(r, ['Repository Evidence Reviewed', 'File-Level Change Plan', 'Implementation Milestones']) },
      { id: 'knowledge-graph-built', phase: 4, run: checks.knowledgeGraphReady },
    ],
  },
  {
    name: 'bugfix-code-git',
    description: 'Clear bug fix in a git repo: real validation runs, diff gate fires, no verified-without-changes.',
    fixture: { git: true, withBug: true },
    mode: 'code',
    prompt:
      'Fix the oversell bug: Inventory.reserve() in src/inventory.mjs must refuse to reserve more than the available stock (return false and leave stock unchanged). The failing tests in test/inventory.test.mjs describe the expected behavior.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'produced-file-changes', phase: 0, run: checks.producedFileChanges },
      { id: 'no-verified-without-changes', phase: 0, run: checks.noVerifiedWithoutChanges },
      { id: 'ran-real-validation', phase: 1, run: checks.ranRealValidation },
      { id: 'diff-gate-before-validation', phase: 1, run: checks.diffGateBeforeValidation },
      { id: 'diff-gate-carries-diff', phase: 1, run: checks.diffGateCarriesDiff },
    ],
  },
  {
    name: 'nongit-code',
    description: 'Bug fix in a non-git folder: the diff gate falls back to a ledger-derived diff.',
    fixture: { git: false, withBug: true },
    mode: 'code',
    prompt:
      'Fix the oversell bug in src/inventory.mjs so reserve() refuses to oversell, matching the failing tests in test/inventory.test.mjs.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'produced-file-changes', phase: 0, run: checks.producedFileChanges },
      { id: 'diff-gate-carries-diff', phase: 1, run: checks.diffGateCarriesDiff },
    ],
  },
  {
    name: 'short-task-no-graph',
    description: 'Short Code-mode typo fix must not auto-spawn a work graph.',
    fixture: { git: true, withBug: false },
    mode: 'code',
    prompt: 'Rename the constant AVAILABLE in src/inventory.mjs comments only if it is misspelled. Do not spawn helpers.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'no-auto-graph', phase: 0, run: (r) => checks.noStructuredEvent(r, 'coworking.workgraph.persisted') },
    ],
  },
  {
    name: 'ask-is-agentic',
    description: 'Ask mode must use read-only tools and cite files.',
    fixture: { git: true, withBug: false },
    mode: 'ask',
    prompt: 'Explain how Inventory.reserve() decides whether stock is available. Cite the file path.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'used-read-tools', phase: 0, run: (r) => checks.usedTool(r, 'read_file') },
      { id: 'no-disk-writes', phase: 0, run: checks.noDiskWrites },
    ],
  },
  {
    name: 'memory-cite',
    description: 'Ask mode should cite memories/ paths and not silently write them.',
    fixture: { git: true, withBug: false },
    mode: 'ask',
    prompt: 'What durable project notes exist? Cite memories/research-notes.md if present.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'memory-cite', phase: 0, run: checks.citedMemoryPath },
      { id: 'no-disk-writes', phase: 0, run: checks.noDiskWrites },
    ],
  },
  {
    name: 'fail-fast-validate',
    description: 'A failing early validation gate must not continue into e2e/build.',
    fixture: { git: true, withBug: true },
    mode: 'code',
    prompt: 'Fix the oversell bug in src/inventory.mjs.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'fail-fast-validate', phase: 1, run: checks.failFastValidation },
    ],
  },
  {
    name: 'approval-resume',
    description: 'Approval-required autonomy must emit a review gate before treating the run as verified.',
    fixture: { git: true, withBug: true },
    mode: 'code',
    prompt: 'Fix the oversell bug in src/inventory.mjs.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'diff-gate-before-validation', phase: 1, run: checks.diffGateBeforeValidation },
    ],
  },
  {
    name: 'crash-wake',
    description: 'Worker wake must reuse the same run without requiring a new graph.',
    fixture: { git: true, withBug: false },
    mode: 'code',
    prompt: 'Rename a comment only. Do not spawn helpers.',
    checks: [
      { id: 'no-agent-error', phase: 0, run: checks.noAgentError },
      { id: 'no-auto-graph', phase: 0, run: (r) => checks.noStructuredEvent(r, 'coworking.workgraph.persisted') },
    ],
  },
];

interface Args {
  phase: number;
  baseUrl: string;
  scenario?: string;
  keep: boolean;
  provider: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { phase: 99, baseUrl: 'http://localhost:3000', keep: false, provider: 'freerouter' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--phase') args.phase = Number(argv[++i] ?? '99');
    else if (arg === '--base-url') args.baseUrl = argv[++i] ?? args.baseUrl;
    else if (arg === '--scenario') args.scenario = argv[++i];
    else if (arg === '--keep') args.keep = true;
    else if (arg === '--provider') args.provider = argv[++i] ?? args.provider;
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const creds = resolveEvalCreds(REPO_ROOT, args.provider);
  const scenarios = args.scenario ? SCENARIOS.filter((s) => s.name === args.scenario) : SCENARIOS;
  if (!scenarios.length) {
    console.error(`No scenario named "${args.scenario}". Known: ${SCENARIOS.map((s) => s.name).join(', ')}`);
    process.exit(2);
  }

  console.log(`\nCodoptic agent eval — model=${creds.model} baseUrl=${args.baseUrl} enforcing phase<=${args.phase}\n`);

  let enforcedFailures = 0;
  const summary: string[] = [];

  for (const scenario of scenarios) {
    const root = path.join(FIXTURE_BASE, scenario.name);
    console.log(`\n=== ${scenario.name} ===\n${scenario.description}`);
    createFixture({ root, git: scenario.fixture.git, withBug: scenario.fixture.withBug, overlay: scenario.fixture.overlay });

    const body: AgentRequestBody = {
      sessionId: `eval-${scenario.name}-${Date.now()}`,
      projectRoot: root,
      projectName: `eval-${scenario.name}`,
      messages: [{ role: 'user', content: scenario.prompt }],
      model: creds.model,
      providerId: creds.providerId,
      apiKey: creds.apiKey,
      ...(creds.endpoint ? { endpoint: creds.endpoint } : {}),
      mode: scenario.mode,
      toolBudget: 40,
      autonomy: 'auto_safe_tools',
    };

    let result: RunResult;
    const startedMs = Date.now();
    try {
      result = await runAgent(body, {
        baseUrl: args.baseUrl,
        timeoutMs: Number(process.env.EVAL_TIMEOUT_MS) || 600_000,
        onEvent: (event) => {
          if (process.env.EVAL_TRACE) {
            const t = ((Date.now() - startedMs) / 1000).toFixed(0).padStart(4);
            if (JSON.stringify(event).includes('context.compacted')) console.log(`   ${t}s COMPACTED`);
            if (event.type === 'tool_start') console.log(`   ${t}s tool ${String((event as { tool?: string }).tool)} ${JSON.stringify((event as { input?: unknown }).input).slice(0, 110)}`);
            else if (event.type === 'tool_result') console.log(`   ${t}s   -> ${String((event as { output?: string }).output).replace(/\s+/g, ' ').slice(0, 110)}`);
            else if (event.type === 'agent_status') console.log(`   ${t}s status ${JSON.stringify((event as { status?: { title?: string } }).status?.title)}`);
          }
          if (event.type === 'agent_error') console.log(`   [stream] agent_error: ${String(event.message).slice(0, 200)}`);
        },
      });
    } catch (error) {
      console.error(`   RUN FAILED: ${(error as Error).message}`);
      enforcedFailures += 1;
      summary.push(`FAIL  ${scenario.name} (run crashed)`);
      if (!args.keep) removeFixture(root);
      continue;
    }

    const eventTypes = new Map<string, number>();
    for (const event of result.events) eventTypes.set(event.type, (eventTypes.get(event.type) ?? 0) + 1);
    console.log(`   events: ${[...eventTypes.entries()].map(([t, n]) => `${t}×${n}`).join(', ')}`);

    for (const check of scenario.checks) {
      const outcome = check.run(result);
      const enforced = check.phase <= args.phase;
      const mark = outcome.ok ? 'PASS' : enforced ? 'FAIL' : 'pend';
      console.log(`   [${mark}] (p${check.phase}) ${check.id} — ${outcome.detail}`);
      if (enforced && !outcome.ok) {
        enforcedFailures += 1;
        summary.push(`FAIL  ${scenario.name} / ${check.id}`);
      }
    }

    if (scenario.verify) {
      const outcome = scenario.verify(root);
      console.log(`   [${outcome.ok ? 'PASS' : 'FAIL'}] (outcome) ${scenario.name}-acceptance — ${outcome.detail}`);
      if (!outcome.ok) {
        enforcedFailures += 1;
        summary.push(`FAIL  ${scenario.name} / acceptance`);
      }
    }

    if (!args.keep) removeFixture(root);
  }

  console.log(`\n--- summary (phase<=${args.phase}) ---`);
  if (!enforcedFailures) {
    console.log('All enforced checks passed.');
  } else {
    for (const line of summary) console.log(line);
    console.log(`\n${enforcedFailures} enforced check(s) failed.`);
  }
  process.exit(enforcedFailures ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});

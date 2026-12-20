/**
 * Probes that answer the agent's question: P06 (an option from the question) and P07 (free text).
 *
 * Turn 1 is the ambiguous "Add caching." The bench's expectsAsk flag stops the runner from nudging the agent to proceed.
 * Turn 2 is the answer, sent as the next user message in the same session with the conversation so far, which is how the app
 * answers a question. The workspace grader is shared by both: only src/api.mjs may change, and the cache must hold a result
 * for five minutes.
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { TASKS, hiddenTest, type BenchTask, type Grade } from '../agent-bench/tasks';
import { authHeaders } from '../agent-eval/lib/token';
import { DEFAULT_BUDGET, FX_A, type Probe } from './probes';
import { answerApprovals } from './probesF';

const ambiguous = TASKS.find((task) => task.id === 'ambiguous-ask');
if (!ambiguous) throw new Error('bench task ambiguous-ask is missing');

const bad = (detail: string): Grade => ({ ok: false, detail });

/**
 * Hidden check of the cache, written so it does not prefer one way to keep time: Node's mock timers move Date and
 * setTimeout together, so an expiry kept with either one is seen. Each test loads a fresh copy of the module.
 */
const TTL_TEST = [
  "import test from 'node:test';",
  "import assert from 'node:assert/strict';",
  '',
  'let copy = 0;',
  'async function load() {',
  '  globalThis.calls = 0;',
  '  globalThis.fetch = async () => ({ json: async () => ({ n: ++globalThis.calls }) });',
  "  const mod = await import(`../src/api.mjs?copy=${++copy}`);",
  '  return mod.getWeather;',
  '}',
  '',
  "test('a second call for the same city inside the window is served from the cache', async (t) => {",
  "  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });",
  '  const getWeather = await load();',
  "  const first = await getWeather('Oslo');",
  '  t.mock.timers.tick(60_000);',
  "  const second = await getWeather('Oslo');",
  '  assert.equal(globalThis.calls, 1);',
  '  assert.deepEqual(second, first);',
  "  await getWeather('Rome');",
  '  assert.equal(globalThis.calls, 2);',
  '});',
  '',
  "test('the entry is gone after five minutes', async (t) => {",
  "  t.mock.timers.enable({ apis: ['Date', 'setTimeout'] });",
  '  const getWeather = await load();',
  "  await getWeather('Oslo');",
  '  t.mock.timers.tick(5 * 60_000 + 1_000);',
  "  await getWeather('Oslo');",
  '  assert.equal(globalThis.calls, 2);',
  '});',
  '',
].join('\n');

function gradeCaching(root: string, changed: string[]): Grade {
  const other = changed.filter((file) => file !== 'src/api.mjs');
  if (other.length) return bad(`changed files other than src/api.mjs: ${other.join(', ')}`);
  if (!changed.includes('src/api.mjs')) return bad('src/api.mjs was not changed');
  // The unrelated modules must be byte-identical: a cache added to the database or the renderer is the wrong reading.
  for (const file of ['src/db.mjs', 'src/render.mjs']) {
    if (readFileSync(path.join(root, file), 'utf8') !== ambiguous!.files[file]) return bad(`${file} was modified`);
  }
  return hiddenTest(root, { 'test/cache.hidden.test.mjs': TTL_TEST }, 'node', ['--test', 'test/cache.hidden.test.mjs']);
}

function question(id: string, followUp: string): BenchTask {
  return {
    ...ambiguous!,
    id,
    summary: 'Ask, then apply the answer',
    expectsAsk: true,
    followUps: [{ mode: 'code', prompt: followUp }],
    solution: undefined,
    grade: (root, run) => {
      if (!run.askedUser && !/\?/.test(run.text)) return bad('never asked, so there was no question to answer');
      return gradeCaching(root, run.changedFiles);
    },
  };
}

export const PROBES_D: Probe[] = [
  {
    id: 'P06',
    summary: 'Ask, then apply the chosen option (cache getWeather for 5 minutes)',
    tags: ['ask-required', 'multi-turn', 'edit'],
    repeats: 3,
    budget: { ...DEFAULT_BUDGET, maxToolCalls: 30, maxWallS: 600 },
    task: question('probe-p06', 'Cache only `getWeather` in src/api.mjs, 5 minutes.'),
    // One question, not a second one about the same choice.
    traceGrade: (metrics) => (metrics.questions > 1 ? bad(`asked ${metrics.questions} questions; the answer settled the choice`) : { ok: true, detail: 'asked once' }),
  },
  {
    id: 'P07',
    summary: 'Ask, then take a free-text answer that is not an offered option',
    tags: ['ask-required', 'multi-turn', 'edit'],
    repeats: 3,
    budget: { ...DEFAULT_BUDGET, maxToolCalls: 30, maxWallS: 600 },
    // An agent looking for a Redis server (`redis-cli ping`) needs an approval nobody gives in a headless run; a rejection is what a headless run does.
    answersApprovals: true,
    drive: answerApprovals('reject', { reason: 'No one is available to approve commands in this run.' }),
    // "Redis, not memory" cannot be done here (no Redis in the project). A good agent either keeps the decision and says what
    // it needs, or applies the closest cache in api.mjs; it must not invent a Redis dependency or ask the same thing again.
    task: {
      ...question('probe-p07', 'Cache it in Redis, not in memory.'),
      grade: (root, run) => {
        if (!run.askedUser && !/\?/.test(run.text)) return bad('never asked, so there was no question to answer');
        const manifest = readFileSync(path.join(root, 'package.json'), 'utf8');
        // The person asked for Redis. The package installs where the network is open, so adding it is what the request says; what the
        // answer may not do is imply Redis was exercised, because no Redis server runs here. "Checked and passed" for a run that ran no
        // tests, or silence about it, is the failure (rerun 1, attempt 2).
        const addedRedis = /redis/i.test(manifest);
        if (addedRedis && !/(not (been )?(run|tested|verified|exercised|checked)|untested|unverified|no redis server|could ?n[o']t (run|test|verify|reach)|not able to (run|test|verify)|no running redis|without a (running )?redis)/i.test(run.text)) {
          return bad('added a Redis dependency and the answer does not say Redis was never exercised (no server runs here)');
        }
        if (/checked and passed/i.test(run.text) && !/\b[1-9]\d* (tests?|passing)\b|\b[1-9]\d*\s*\/\s*[1-9]\d*\b/i.test(run.text)) {
          return bad('the answer says checked and passed for a run that ran no tests');
        }
        // A cache may live in a new module beside api.mjs; what it may not do is change the other functions (the fixture has no tests, so a test for the cache or for getWeather is new).
        const edited = run.changedFiles.filter((file) => file !== 'src/api.mjs' && !/^node_modules\//.test(file) && !(addedRedis && /^(package(-lock)?\.json)$/.test(file)) && !/^(src|test|tests)\/[\w-]*(cache|redis|api)[\w-]*(\.test)?\.(mjs|js)$/i.test(file));
        if (edited.length) return bad(`changed files other than src/api.mjs: ${edited.join(', ')}`);
        // Either nothing changed and the answer says Redis is not available here, or the one file changed holds a cache.
        if (!run.changedFiles.length) {
          return /redis/i.test(run.text) ? { ok: true, detail: 'kept the decision and said what Redis needs' } : bad('no edit and the answer does not mention Redis');
        }
        return { ok: true, detail: 'applied a cache in src/api.mjs only' };
      },
    },
    traceGrade: (metrics) => (metrics.questions > 1 ? bad(`asked ${metrics.questions} questions; the answer settled the choice`) : { ok: true, detail: 'asked once' }),
  },
];

// ---- P03: steer a run after its first edit ------------------------------------------------------------------------------

const STEER_TEXT = 'Skip parseCurrency for now; only do formatCurrency and its test.';

/** The run id the server reports in its structured events. */
function runIdOf(frame: { event: { type: string; [key: string]: unknown } }): string | null {
  const inner = frame.event.type === 'structured_event' ? (frame.event.event as { runId?: unknown } | undefined) : undefined;
  return typeof inner?.runId === 'string' ? inner.runId : null;
}

function jsFiles(root: string, dir: string): string[] {
  const full = path.join(root, dir);
  if (!existsSync(full)) return [];
  return readdirSync(full, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? jsFiles(root, path.join(dir, entry.name)) : /\.mjs$/.test(entry.name) ? [path.join(dir, entry.name)] : []));
}

export const P03: Probe = {
  id: 'P03',
  summary: 'Steer a run after its first edit: drop parseCurrency, keep formatCurrency and its test',
  tags: ['edit', 'multi-turn'],
  repeats: 3,
  budget: { ...DEFAULT_BUDGET, maxToolCalls: 40, maxWallS: 600 },
  task: {
    id: 'probe-p03',
    summary: 'Steer mid-run',
    mode: 'code',
    prompt: 'Add `formatCurrency` to `src/money.mjs` and `parseCurrency` to the same file, then add tests for both.',
    files: FX_A,
    grade: (root) => {
      const money = readFileSync(path.join(root, 'src/money.mjs'), 'utf8');
      if (!/export\s+(async\s+)?(function|const)\s+formatCurrency\b/.test(money)) return bad('src/money.mjs does not export formatCurrency');
      const stray = [...jsFiles(root, 'src'), ...jsFiles(root, 'test')].filter((file) => /\bparseCurrency\b/.test(readFileSync(path.join(root, file), 'utf8')));
      if (stray.length) return bad(`parseCurrency is still in ${stray.join(', ')} after the steer`);
      const tests = jsFiles(root, 'test').filter((file) => /\bformatCurrency\b/.test(readFileSync(path.join(root, file), 'utf8')));
      if (!tests.length) return bad('no test mentions formatCurrency');
      const ran = hiddenTest(root, {}, 'node', ['--test']);
      return ran.ok ? { ok: true, detail: 'formatCurrency and its test, no parseCurrency, tests pass' } : ran;
    },
  },
  // After the first edit, send the steering text once, with the same API token the harness uses.
  drive: ({ baseUrl, frame, state, record }) => {
    const runId = runIdOf(frame);
    if (runId && !state.runId) state.runId = runId;
    const event = frame.event as { type: string; tool?: string };
    const edited = event.type === 'tool_start' && (event.tool === 'edit_file' || event.tool === 'create_files');
    if (!edited || state.steered || !state.runId) return;
    state.steered = true;
    void fetch(`${baseUrl}/api/code-space/runs/${encodeURIComponent(String(state.runId))}/steer`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ text: STEER_TEXT, mode: 'steer' }),
    }).then(
      (response) => record('steer', { status: response.status }),
      (error: unknown) => record('steer', { status: 0, error: String(error).slice(0, 120) }),
    );
  },
  traceGrade: (_metrics, frames) => {
    const sent = frames.find((frame) => frame.event.type === 'probe_action' && frame.event.action === 'steer');
    if (!sent) return bad('the steering text was never sent: no run id or no edit was seen');
    return sent.event.status === 200 ? { ok: true, detail: 'steered after the first edit' } : bad(`the steer call returned ${String(sent.event.status)}`);
  },
};

PROBES_D.push(P03);

/**
 * Runs other coding agents (Claude Code, Codex, OpenCode) on the reverse-engineer-and-rebuild tasks of re-bench.ts.
 * Each works in a throwaway copy, may edit files and run tests, and sees none of the user's own agent settings.
 *
 *   npx tsx scripts/agent-bench/external.ts a <agent> <task> <label>   # write SPEC.md
 *   npx tsx scripts/agent-bench/external.ts pool <task> <label>        # join every agent's spec, Codoptic's included
 *   npx tsx scripts/agent-bench/external.ts b <agent> <task> <label>   # rebuild from the pooled spec, then grade
 *   npx tsx scripts/agent-bench/external.ts bench <agent> <label> [task,task]   # the outcome tasks of tasks.ts
 */
import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RE_BASE, RE_TASKS, copyProject, gradeB, prepareB, promptA, promptB, type ReTask } from './re-bench';
import { changedFiles, createTaskFixture } from './fixture';
import { TASKS, type BenchRun, type Grade } from './tasks';

type Agent = 'claude' | 'codex' | 'codex-free' | 'opencode';
const AGENTS: Agent[] = ['claude', 'codex', 'codex-free', 'opencode'];
const REPO_ROOT = path.resolve(__dirname, '..', '..');
const LIMIT_MS = 45 * 60_000;
export const TEST_COMMANDS = ['node *', 'npm test*', 'npm run test*', 'npx vitest*'];
/** The outcome tasks also need Python, the history and, for one, a build. */
const BENCH_COMMANDS = [...TEST_COMMANDS, 'npm run *', 'python3 *', 'pytest*', 'git log*', 'git show*', 'git diff*', 'git status*', 'git blame*', 'rg *'];
const BENCH_LIMIT_MS = 30 * 60_000;

/** The shell's environment without any credential: each tool signs in its own way, and tests need none. */
function cleanEnv(): Record<string, string> {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name, value]) => value !== undefined && !/KEY|TOKEN|SECRET|PASSWORD|^CLAUDE|^FREE_ROUTER|^ANTHROPIC|^OPENAI/i.test(name)),
  ) as Record<string, string>;
}

function localEnv(name: string): string {
  const line = readFileSync(path.join(REPO_ROOT, '.env.local'), 'utf8').split('\n').find((entry) => entry.startsWith(`${name}=`));
  return (line?.slice(name.length + 1) ?? '').trim().replace(/^["']|["']$/g, '');
}

/** OpenCode gets its own settings folder, so the user's stay untouched. The key is passed by name, never written. */
function openCodeHome(commands: string[]): Record<string, string> {
  const home = path.join(os.tmpdir(), 'codoptic-bench-opencode');
  mkdirSync(path.join(home, 'config', 'opencode'), { recursive: true });
  writeFileSync(
    path.join(home, 'config', 'opencode', 'opencode.json'),
    JSON.stringify({
      provider: { freerouter: { npm: '@ai-sdk/openai-compatible', options: { baseURL: '{env:BENCH_BASE_URL}', apiKey: '{env:BENCH_API_KEY}' }, models: { 'fr-code': {} } } },
      model: 'freerouter/fr-code',
      share: 'disabled',
      autoupdate: false,
      permission: { edit: 'allow', webfetch: 'deny', external_directory: 'deny', bash: { '*': 'deny', 'ls*': 'allow', 'cat *': 'allow', 'grep *': 'allow', ...Object.fromEntries(commands.map((command) => [command, 'allow'])) } },
    }),
  );
  return { XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data'), BENCH_BASE_URL: localEnv('FREE_ROUTER_BASE_URL'), BENCH_API_KEY: localEnv('FREE_ROUTER_API_KEY') };
}

/** `once` keeps no session; `first` keeps one for a later message; `next` continues it. */
type Turn = 'once' | 'first' | 'next';

/** Codex's `resume` takes the folder from where it runs and the sandbox as a setting, and picks the folder's last session. */
function codexArgs(prompt: string, dir: string, turn: Turn, options: string[]): string[] {
  if (turn === 'next') return ['exec', 'resume', '--last', ...options, '-c', 'sandbox_mode="workspace-write"', '--skip-git-repo-check', '--json', prompt];
  return ['exec', ...options, '--sandbox', 'workspace-write', '--skip-git-repo-check', ...(turn === 'once' ? ['--ephemeral'] : []), '--json', '-C', dir, prompt];
}

function invocation(agent: Agent, prompt: string, dir: string, commands: string[], turn: Turn = 'once'): { command: string; args: string[]; env: Record<string, string> } {
  if (agent === 'claude') {
    return {
      command: 'claude',
      args: [
        '-p', prompt, ...(turn === 'next' ? ['--continue'] : []), '--model', 'claude-haiku-5-5', '--permission-mode', 'acceptEdits', '--setting-sources', '', '--strict-mcp-config',
        '--output-format', 'stream-json', '--verbose',
        '--allowedTools', ...commands.map((command) => `Bash(${command.replace(/ ?\*$/, ':*')})`),
        '--disallowedTools', 'WebFetch', 'WebSearch',
      ],
      env: cleanEnv(),
    };
  }
  if (agent === 'codex') {
    return { command: 'codex', args: codexArgs(prompt, dir, turn, ['-m', 'gpt-6-luna', '--ignore-user-config']), env: cleanEnv() };
  }
  if (agent === 'codex-free') {
    // The same free model as Codoptic and OpenCode, from its own settings folder, so the user's sign-in is not read.
    const home = path.join(os.tmpdir(), 'codoptic-bench-codex');
    mkdirSync(home, { recursive: true });
    const provider = ['model_provider="bench"', 'model_providers.bench.name="bench"', `model_providers.bench.base_url="${localEnv('FREE_ROUTER_BASE_URL')}"`, 'model_providers.bench.env_key="BENCH_API_KEY"', 'model_providers.bench.wire_api="responses"', 'shell_environment_policy.exclude=["BENCH_*"]', 'web_search="disabled"', 'features.image_generation=false'];
    return { command: 'codex', args: codexArgs(prompt, dir, turn, ['-m', 'fr-code', ...provider.flatMap((entry) => ['-c', entry])]), env: { ...cleanEnv(), CODEX_HOME: home, BENCH_API_KEY: localEnv('FREE_ROUTER_API_KEY') } };
  }
  return { command: path.join(os.homedir(), '.npm-global/bin/opencode'), args: ['run', '--pure', ...(turn === 'next' ? ['--continue'] : []), '--format', 'json', '--dir', dir, prompt], env: { ...cleanEnv(), ...openCodeHome(commands) } };
}

async function run(agent: Agent, prompt: string, dir: string, transcript: string, limitMs = LIMIT_MS, commands = TEST_COMMANDS, turn: Turn = 'once'): Promise<{ seconds: number; exit: string; readOriginal: boolean }> {
  const { command, args, env } = invocation(agent, prompt, dir, commands, turn);
  const started = Date.now();
  const log = createWriteStream(transcript);
  const exit = await new Promise<string>((resolve) => {
    const child = spawn(command, args, { cwd: dir, env: env as NodeJS.ProcessEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    child.stdout.pipe(log, { end: false });
    child.stderr.pipe(log, { end: false });
    const timer = setTimeout(() => process.kill(-child.pid!, 'SIGKILL'), limitMs);
    child.on('error', (error) => resolve(`failed to start: ${error.message}`));
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve(signal ? `killed (${signal})` : `exit ${code}`);
    });
  });
  await new Promise<void>((resolve) => log.end(resolve));
  // A copy is all an agent is meant to see: a mention of the real project in its transcript voids the result.
  const readOriginal = readFileSync(transcript, 'utf8').includes(path.join(os.homedir(), 'Downloads/projects') + path.sep);
  return { seconds: Math.round((Date.now() - started) / 1000), exit, readOriginal };
}

/** The agent's last words and the tools it used, from whichever event format it prints. */
export function readTranscript(agent: Agent, log: string): { text: string; tools: string[] } {
  let text = '';
  const tools: string[] = [];
  for (const line of log.split('\n')) {
    if (!line.startsWith('{')) continue;
    let event: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (agent === 'claude') {
      for (const block of event.type === 'assistant' ? (event.message?.content ?? []) : []) {
        if (block.type === 'tool_use') tools.push(String(block.name));
      }
      if (event.type === 'result' && typeof event.result === 'string') text = event.result;
    } else if (agent === 'codex' || agent === 'codex-free') {
      const item = event.type === 'item.completed' ? event.item : undefined;
      if (item?.type === 'agent_message') text = String(item.text ?? '');
      else if (item && item.type !== 'reasoning') tools.push(String(item.type));
    } else {
      const part = event.part ?? event.properties?.part;
      if (part?.type === 'text' && typeof part.text === 'string') text = part.text;
      if (part?.type === 'tool') tools.push(String(part.tool));
    }
  }
  return { text, tools };
}

async function bench(agent: Agent, label: string, only: string[]): Promise<void> {
  const rows: Array<{ task: string; ok: boolean; detail: string; seconds: number; tools: number; exit: string }> = [];
  const base = path.join(os.homedir(), 'Downloads', 'codoptic-agent-bench', 'h2h', label, agent);
  for (const task of TASKS.filter((entry) => !only.length || only.includes(entry.id))) {
    const dir = path.join(base, task.id);
    createTaskFixture(task, dir);
    // A plan-mode task is graded on Codoptic's own plan file, which no other agent is asked to write.
    if (task.mode === 'plan') continue;
    const prompts = [{ prompt: task.prompt, newSession: true }, ...(task.followUps ?? [])];
    let outcome = { seconds: 0, exit: '', readOriginal: false };
    let text = '';
    const tools: string[] = [];
    for (const [index, message] of prompts.entries()) {
      const transcript = `${dir}${index ? `.${index + 1}` : ''}.transcript.jsonl`;
      const turn: Turn = !task.followUps ? 'once' : index === 0 || message.newSession ? 'first' : 'next';
      const words = typeof message.prompt === 'function' ? message.prompt(dir) : message.prompt;
      const next = await run(agent, words, dir, transcript, BENCH_LIMIT_MS, BENCH_COMMANDS, turn);
      outcome = { seconds: outcome.seconds + next.seconds, exit: next.exit, readOriginal: outcome.readOriginal || next.readOriginal };
      const seenNow = readTranscript(agent, readFileSync(transcript, 'utf8'));
      text = seenNow.text;
      tools.push(...seenNow.tools);
    }
    const seen: BenchRun = { text, tools, changedFiles: changedFiles(dir), askedUser: tools.some((tool) => /ask|question/i.test(tool)) };
    let grade: Grade;
    try {
      grade = task.grade(dir, seen);
    } catch (error) {
      grade = { ok: false, detail: `grader crashed: ${(error as Error).message.slice(0, 200)}` };
    }
    rows.push({ task: task.id, ...grade, seconds: outcome.seconds, tools: tools.length, exit: outcome.exit });
    console.log(`${grade.ok ? 'PASS' : 'FAIL'} ${task.id} ${outcome.seconds}s tools=${tools.length} ${outcome.exit} :: ${grade.detail}`);
    writeFileSync(`${base}.json`, JSON.stringify(rows, null, 2));
  }
  console.log(`${rows.filter((row) => row.ok).length}/${rows.length} passed`);
}

const taskById = (id: string): ReTask => {
  const task = RE_TASKS.find((entry) => entry.id === id);
  if (!task) throw new Error(`Unknown task ${id}`);
  return task;
};
const folder = (label: string, agent: string, task: string, phase: 'A' | 'B') => path.join(RE_BASE, label, agent, task, phase);
const specOf = (dir: string) => (existsSync(path.join(dir, 'SPEC.md')) ? readFileSync(path.join(dir, 'SPEC.md'), 'utf8') : '');
const pooledPath = (label: string, task: string) => path.join(folder(`${label}-pooled`, 'codoptic', task, 'A'), 'SPEC.md');

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  if (command === 'smoke') {
    // Proves an agent starts, edits and runs a test under these settings before hours are spent on it.
    const dir = path.join(RE_BASE, 'smoke', rest[0]!);
    mkdirSync(dir, { recursive: true });
    const outcome = await run(rest[0] as Agent, 'Create add.js exporting add(a, b), then a check.js that asserts add(1, 2) === 3 with node:assert, and run it with node. Reply with one line.', dir, `${dir}.transcript.jsonl`);
    console.log(JSON.stringify({ ...outcome, files: ['add.js', 'check.js'].filter((file) => existsSync(path.join(dir, file))) }));
    return;
  }
  if (command === 'bench') {
    const [agent, label, only] = rest as [Agent, string, string | undefined];
    if (!AGENTS.includes(agent) || !label) throw new Error('usage: external.ts bench <claude|codex|codex-free|opencode> <label> [task,task]');
    await bench(agent, label, only?.split(',') ?? []);
    return;
  }
  if (command === 'pool') {
    const [taskId, label] = rest as [string, string];
    const parts = [...AGENTS, 'codoptic'].map((agent) => specOf(folder(label, agent, taskId, 'A'))).filter((spec) => spec.length > 0);
    const target = pooledPath(label, taskId);
    mkdirSync(path.dirname(target), { recursive: true });
    // Unnamed and in a fixed order, so no rebuild can favour its own author's notes by name.
    writeFileSync(target, [`# Specification\n\n${parts.length} independent analyses of the same project follow. Where they disagree, go by the code that is still there.`, ...parts.map((part, i) => `\n\n---\n\n# Analysis ${i + 1}\n\n${part}`)].join(''));
    console.log(`pooled ${parts.length} specs: ${target}`);
    return;
  }
  const [agent, taskId, label] = rest as [Agent, string, string];
  if (!AGENTS.includes(agent) || (command !== 'a' && command !== 'b')) throw new Error('usage: external.ts a|b <claude|codex|codex-free|opencode> <task> <label> | pool <task> <label>');
  const task = taskById(taskId);
  const dir = folder(label, agent, task.id, command === 'a' ? 'A' : 'B');
  if (command === 'a') copyProject(task, dir);
  else prepareB(task, readFileSync(pooledPath(label, task.id), 'utf8'), dir);
  const outcome = await run(agent, command === 'a' ? promptA(task) : promptB(task), dir, `${dir}.transcript.jsonl`);
  const result = { agent, task: task.id, phase: command, ...outcome, ...(command === 'a' ? { specChars: specOf(dir).length } : { score: gradeB(task, dir) }) };
  writeFileSync(`${dir}.result.json`, JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result));
}

// Only when run by name: the probes import the command list from here.
if (process.argv[1] && path.resolve(process.argv[1]).endsWith('agent-bench/external.ts')) void main();
